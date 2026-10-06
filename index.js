require("dotenv").config();

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const {
  Client,
  GatewayIntentBits,
  Events,
  ChannelType,
  ChannelFlagsBitField,
  EmbedBuilder,
  PermissionFlagsBits,
} = require("discord.js");

const config = require("./config.json");
const { hasAny, checkRole } = require("./policy");

const client = new Client({
  intents: [GatewayIntentBits.Guilds],
});

const allowedMentions = { parse: [] };
const activeActions = new Set();

const dataFolder = path.join(__dirname, "data");
const databasePath = path.join(dataFolder, "infractions.json");

fs.mkdirSync(dataFolder, { recursive: true });

let infractions = [];

if (fs.existsSync(databasePath)) {
  infractions = JSON.parse(
    fs.readFileSync(databasePath, "utf8")
  );

  if (!Array.isArray(infractions)) {
    throw new Error(
      "The infraction database is invalid. Restore a backup."
    );
  }
}

function saveInfractions() {
  const temporaryPath = databasePath + ".tmp";

  fs.writeFileSync(
    temporaryPath,
    JSON.stringify(infractions, null, 2)
  );

  fs.renameSync(temporaryPath, databasePath);
}

function createPanel(title, description, color = 0x3498db) {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setFooter({
      text: "Florida State Roleplay | Staff Management",
    })
    .setTimestamp();
}

async function replyPanel(
  interaction,
  title,
  description,
  color = 0x3498db,
  fields = []
) {
  const embed = createPanel(title, description, color);

  if (fields.length > 0) {
    embed.addFields(fields);
  }

  return interaction.editReply({
    content: null,
    embeds: [embed],
    allowedMentions,
  });
}

async function sendRoleLog(
  title,
  actor,
  target,
  role,
  reason,
  previousRanks
) {
  const channel = await target.guild.channels.fetch(
    config.promotionLogId
  );

  if (
    !channel?.isTextBased() ||
    typeof channel.send !== "function"
  ) {
    throw new Error(
      "The role log channel must support messages."
    );
  }

  const embed = createPanel(title, reason, 0x2ecc71)
    .addFields(
      {
        name: "Staff Member",
        value: `<@${target.id}> (${target.id})`,
      },
      {
        name: "Assigned Role",
        value: `<@&${role.id}>`,
      },
      {
        name: "Issued By",
        value: `<@${actor.id}> (${actor.id})`,
      }
    );

  if (previousRanks.length > 0) {
    embed.addFields({
      name: "Previous Rank",
      value: previousRanks
        .map((rank) => `<@&${rank.id}>`)
        .join(", "),
    });
  }

  await channel.send({
    embeds: [embed],
    allowedMentions,
  });
}

client.once(Events.ClientReady, (readyClient) => {
  console.log(`Logged in as ${readyClient.user.tag}`);
  console.log("FSS Bot is online.");
  console.log(
    "Staff commands and permission checks are active."
  );
  console.log("Public embed responses are enabled.");
});

client.on(Events.InteractionCreate, async (interaction) => {
  if (!interaction.isChatInputCommand()) return;

  if (interaction.guildId !== config.guildId) {
    await interaction.reply({
      embeds: [
        createPanel(
          "Command Unavailable",
          "This bot is configured for a different server.",
          0xe74c3c
        ),
      ],
      allowedMentions,
    });

    return;
  }

  // Public response: no ephemeral flag.
  try {
    await interaction.deferReply();
  } catch (error) {
    console.error(
      `Could not acknowledge command: ${
        error.code || error.name
      }`
    );
    return;
  }

  let actionKey;
  let actionLocked = false;

  try {
    const guild = interaction.guild;
    const user = interaction.options.getUser(
      "member",
      true
    );

    const actor = await guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });

    const isInfractionCommand =
      interaction.commandName === "infraction" ||
      interaction.commandName === "infractions";

    const authorizedRoles = isInfractionCommand
      ? config.infractionRoleIds
      : config.authorizedRoleIds;

    if (!hasAny(actor, authorizedRoles)) {
      throw new Error(
        "You do not have an authorized role for this command."
      );
    }

    // View saved infraction history.
    if (interaction.commandName === "infractions") {
      const memberRecords = infractions
        .filter((record) => record.memberId === user.id)
        .reverse();

      const page =
        interaction.options.getInteger("page") || 1;

      const totalPages = Math.max(
        1,
        Math.ceil(memberRecords.length / 5)
      );

      const pageRecords = memberRecords.slice(
        (page - 1) * 5,
        page * 5
      );

      if (pageRecords.length === 0) {
        await replyPanel(
          interaction,
          "Staff Infraction History",
          memberRecords.length === 0
            ? `<@${user.id}> has no recorded infractions.`
            : `No records were found on page ${page}. There are ${totalPages} pages.`
        );
        return;
      }

      const summary = createPanel(
        "Staff Infraction History",
        `Records for <@${user.id}>.`
      ).addFields(
        {
          name: "Total Infractions",
          value: String(memberRecords.length),
          inline: true,
        },
        {
          name: "Page",
          value: `${page} of ${totalPages}`,
          inline: true,
        }
      );

      const recordEmbeds = pageRecords.map((record) => {
        const forumLink = record.threadId
          ? `[View forum post](https://discord.com/channels/${config.guildId}/${record.threadId})`
          : "No forum post link was saved.";

        return createPanel(
          record.type,
          record.reason,
          0xe74c3c
        )
          .addFields(
            {
              name: "Issued By",
              value: `<@${record.issuerId}>`,
            },
            {
              name: "Record ID",
              value: record.id,
            },
            {
              name: "Forum Post",
              value: forumLink,
            }
          )
          .setTimestamp(new Date(record.date));
      });

      await interaction.editReply({
        embeds: [summary, ...recordEmbeds],
        allowedMentions,
      });

      return;
    }

    // Prevent overlapping changes to the same member.
    actionKey = `${guild.id}:${user.id}`;

    if (activeActions.has(actionKey)) {
      throw new Error(
        "Another action is running for this member. Try again shortly."
      );
    }

    activeActions.add(actionKey);
    actionLocked = true;

    const target = await guild.members.fetch({
      user: user.id,
      force: true,
    });

    const reason = interaction.options.getString(
      "reason",
      true
    );

    // Record an infraction and create its forum post.
    if (interaction.commandName === "infraction") {
      if (
        actor.id === target.id ||
        target.user.bot ||
        target.id === guild.ownerId
      ) {
        throw new Error(
          "You cannot issue an infraction to yourself, a bot, or the server owner."
        );
      }

      if (
        actor.id !== guild.ownerId &&
        target.roles.highest.comparePositionTo(
          actor.roles.highest
        ) >= 0
      ) {
        throw new Error(
          "The staff member must be below your highest role."
        );
      }

      const staffRoleIds = [
        ...config.rankRoleIds,
        config.managerRoleId,
        ...config.authorizedRoleIds,
      ];

      if (!hasAny(target, staffRoleIds)) {
        throw new Error(
          "This member does not have a configured staff role."
        );
      }

      const forum = await guild.channels.fetch(
        config.infractionForumId
      );

      if (forum?.type !== ChannelType.GuildForum) {
        throw new Error(
          "The infraction channel must be a Forum channel. Check infractionForumId in config.json."
        );
      }

      const tagIds = config.infractionTagIds || [];

      if (
        tagIds.some(
          (id) =>
            !forum.availableTags.some(
              (tag) => tag.id === id
            )
        )
      ) {
        throw new Error(
          "An infraction forum tag ID is invalid. Check config.json."
        );
      }

      if (
        forum.flags.has(
          ChannelFlagsBitField.Flags.RequireTag
        ) &&
        tagIds.length === 0
      ) {
        throw new Error(
          "This forum requires a tag. Add an existing tag ID to infractionTagIds in config.json."
        );
      }

      const record = {
        id: randomUUID(),
        memberId: target.id,
        issuerId: actor.id,
        type: interaction.options.getString(
          "type",
          true
        ),
        reason,
        date: new Date().toISOString(),
        threadId: null,
      };

      infractions.push(record);

      try {
        saveInfractions();
      } catch (error) {
        infractions.pop();
        throw error;
      }

      const infractionEmbed = createPanel(
        "Staff Infraction",
        record.reason,
        0xe74c3c
      )
        .addFields(
          {
            name: "Staff Member",
            value: `<@${target.id}> (${target.id})`,
          },
          {
            name: "Issued By",
            value: `<@${actor.id}> (${actor.id})`,
          },
          {
            name: "Type",
            value: record.type,
          },
          {
            name: "Record ID",
            value: record.id,
          }
        )
        .setTimestamp(new Date(record.date));

      let post;

      try {
        post = await forum.threads.create({
          name: (
            `${record.type} | ${user.username} | ` +
            record.id.slice(0, 8)
          ).slice(0, 100),
          appliedTags: tagIds,
          message: {
            embeds: [infractionEmbed],
            allowedMentions,
          },
        });
      } catch (error) {
        console.error(
          `Forum post failed: ${
            error.code || error.name
          }`
        );

        await replyPanel(
          interaction,
          "Infraction Saved — Forum Post Failed",
          "The infraction was saved, but its forum post could not be created. Check the bot's forum permissions before retrying.",
          0xf39c12,
          [
            {
              name: "Staff Member",
              value: `<@${target.id}>`,
            },
            {
              name: "Record ID",
              value: record.id,
            },
          ]
        );

        return;
      }

      record.threadId = post.id;

      try {
        saveInfractions();
      } catch (error) {
        console.error(
          `Forum link save failed: ${
            error.code || error.name
          }`
        );

        await replyPanel(
          interaction,
          "Infraction Posted — Link Save Failed",
          `The infraction was saved and [its forum post was created](${post.url}), but the post link could not be saved to the database. Check disk access.`,
          0xf39c12,
          [
            {
              name: "Record ID",
              value: record.id,
            },
          ]
        );

        return;
      }

      await replyPanel(
        interaction,
        "Infraction Logged",
        record.reason,
        0xe74c3c,
        [
          {
            name: "Staff Member",
            value: `<@${target.id}>`,
          },
          {
            name: "Type",
            value: record.type,
            inline: true,
          },
          {
            name: "Issued By",
            value: `<@${actor.id}>`,
            inline: true,
          },
          {
            name: "Forum Post",
            value: `[View infraction](${post.url})`,
          },
          {
            name: "Record ID",
            value: record.id,
          },
        ]
      );

      return;
    }

    // Fetch current roles before checking authority.
    await guild.roles.fetch();

    const bot = await guild.members.fetchMe();

    if (
      !bot.permissions.has(
        PermissionFlagsBits.ManageRoles
      )
    ) {
      throw new Error(
        "The bot needs the Manage Roles permission."
      );
    }

    const managerRole = guild.roles.cache.get(
      config.managerRoleId
    );

    let assignedRole;
    let previousRanks = [];

    if (interaction.commandName === "promote") {
      // Manager is a group role and is not added here.
      const ranks = config.rankRoleIds.map((id) =>
        guild.roles.cache.get(id)
      );

      if (ranks.some((role) => !role)) {
        throw new Error(
          "A configured staff rank no longer exists. Check rankRoleIds in config.json."
        );
      }

      let currentRankIndex = -1;

      for (
        let index = 0;
        index < ranks.length;
        index++
      ) {
        if (target.roles.cache.has(ranks[index].id)) {
          currentRankIndex = index;
        }
      }

      if (currentRankIndex === -1) {
        throw new Error(
          "This member has no configured staff rank. Use /giverole to assign their first rank."
        );
      }

      if (currentRankIndex === ranks.length - 1) {
        throw new Error(
          "This member already has the highest configured rank."
        );
      }

      assignedRole = ranks[currentRankIndex + 1];

      previousRanks = ranks.filter((role) =>
        target.roles.cache.has(role.id)
      );
    } else if (
      interaction.commandName === "giverole"
    ) {
      const selectedRole =
        interaction.options.getRole("role", true);

      assignedRole = guild.roles.cache.get(
        selectedRole.id
      );
    } else {
      throw new Error(
        "Unknown command. Register the commands again."
      );
    }

    if (!assignedRole) {
      throw new Error(
        "The selected role no longer exists."
      );
    }

    // Enforces Director restrictions for both commands.
    checkRole(
      actor,
      target,
      assignedRole,
      bot,
      managerRole,
      config.directorRoleIds,
      guild.ownerId
    );

    if (target.roles.cache.has(assignedRole.id)) {
      throw new Error(
        "This member already has that role."
      );
    }

    if (
      previousRanks.some(
        (role) =>
          role.managed ||
          role.comparePositionTo(
            bot.roles.highest
          ) >= 0
      )
    ) {
      throw new Error(
        "The bot cannot remove a current staff rank. Move its role higher."
      );
    }

    const auditReason = (
      `${interaction.commandName} by ` +
      `${interaction.user.tag} (${actor.id}): ${reason}`
    ).slice(0, 512);

    await target.roles.add(
      assignedRole,
      auditReason
    );

    if (previousRanks.length > 0) {
      try {
        await target.roles.remove(
          previousRanks,
          auditReason
        );
      } catch (error) {
        try {
          await target.roles.remove(
            assignedRole,
            "Rollback after failed promotion"
          );
        } catch {
          throw new Error(
            "The promotion partially failed, and rollback failed. Check this member's roles manually."
          );
        }

        throw new Error(
          "The previous ranks could not be removed. The new rank was rolled back. Check this member's roles."
        );
      }
    }

    const isPromotion =
      interaction.commandName === "promote";

    const title = isPromotion
      ? "Staff Promotion"
      : "Role Assignment";

    let logNotice = "";

    try {
      await sendRoleLog(
        title,
        actor,
        target,
        assignedRole,
        reason,
        previousRanks
      );
    } catch (error) {
      console.error(
        `Role log failed: ${
          error.code || error.name
        }`
      );

      logNotice =
        "\n\nThe role change succeeded, but the log could not be posted. Check the log channel permissions.";
    }

    const responseFields = [
      {
        name: "Staff Member",
        value: `<@${target.id}>`,
      },
      {
        name: isPromotion
          ? "New Rank"
          : "Assigned Role",
        value: `<@&${assignedRole.id}>`,
      },
      {
        name: "Issued By",
        value: `<@${actor.id}>`,
      },
    ];

    if (previousRanks.length > 0) {
      responseFields.push({
        name: "Previous Rank",
        value: previousRanks
          .map((rank) => `<@&${rank.id}>`)
          .join(", "),
      });
    }

    await replyPanel(
      interaction,
      isPromotion
        ? "Promotion Completed"
        : "Role Assigned",
      reason + logNotice,
      logNotice ? 0xf39c12 : 0x2ecc71,
      responseFields
    );
  } catch (error) {
    console.error(
      `Command failed: ${
        error.code || error.name
      }`
    );

    const message = error.code
      ? "The action failed. Check bot permissions, role hierarchy, and disk access."
      : error.message;

    await replyPanel(
      interaction,
      "Command Failed",
      message,
      0xe74c3c
    ).catch(() => {});
  } finally {
    if (actionLocked) {
      activeActions.delete(actionKey);
    }
  }
});

client.on(Events.Error, (error) => {
  console.error(
    `Discord client error: ${
      error.code || error.name
    }`
  );
});

if (!process.env.DISCORD_TOKEN) {
  throw new Error(
    "Add DISCORD_TOKEN to your environment variables. Developer Error"
  );
}

client.login(process.env.DISCORD_TOKEN).catch((error) => {
  console.error(
    `Login failed: ${error.code || error.name}`
  );
  process.exitCode = 1;
});