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
const ticketSystem = require("./tickets");

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
  ],
});

if (fs.existsSync(path.join(__dirname, "nicknames.js"))) {
  require("./nicknames")(client);
}

const allowedMentions = { parse: [] };
const activeActions = new Set();

const dataFolder = path.join(__dirname, "data");
const databasePath = path.join(dataFolder, "infractions.json");

fs.mkdirSync(dataFolder, { recursive: true });

let infractions = fs.existsSync(databasePath)
  ? JSON.parse(fs.readFileSync(databasePath, "utf8"))
  : [];

if (!Array.isArray(infractions)) {
  throw new Error(
    "Invalid infraction database. Restore a backup."
  );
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
    embeds: [embed],
    allowedMentions,
  });
}

function infractionEmbed(record) {
  const revoked = Boolean(record.revoked);

  const embed = createPanel(
    revoked
      ? "Staff Infraction — Revoked"
      : "Staff Infraction",
    record.reason,
    revoked ? 0x95a5a6 : 0xe74c3c
  )
    .addFields(
      {
        name: "Staff Member",
        value: `<@${record.memberId}> (${record.memberId})`,
      },
      {
        name: "Issued By",
        value: `<@${record.issuerId}>`,
      },
      {
        name: "Type",
        value: record.type,
        inline: true,
      },
      {
        name: "Status",
        value: revoked ? "Revoked" : "Active",
        inline: true,
      },
      {
        name: "Record ID",
        value: record.id,
      }
    )
    .setTimestamp(new Date(record.date));

  if (revoked) {
    embed.addFields(
      {
        name: "Revoked By",
        value: `<@${record.revokedBy}>`,
      },
      {
        name: "Revocation Reason",
        value: record.revocationReason,
      },
      {
        name: "Revoked At",
        value: `<t:${Math.floor(
          new Date(record.revokedAt).getTime() / 1000
        )}:F>`,
      }
    );
  }

  if (
    record.type === "Rank Blacklist" &&
    record.blacklistedRoleId
  ) {
    embed.addFields({
      name: "Blacklisted Rank",
      value: `<@&${record.blacklistedRoleId}>`,
    });
  }

  if (
    record.type === "Rank Blacklist" ||
    record.type === "Rank Lock"
  ) {
    embed.addFields({
      name: "Rank Restriction",
      value: revoked
        ? "This restriction has been revoked. Other active restrictions still apply."
        : record.type === "Rank Blacklist"
          ? "The selected rank cannot be assigned through this bot until this record is revoked. Current roles are unchanged."
          : "Staff rank changes through this bot are blocked until this record is revoked.",
    });
  }

  if (record.proofUrl) {
    embed.addFields({
      name: "Evidence",
      value: `[View screenshot or clip](${record.proofUrl})`,
    });
  }

  return embed;
}

async function syncInfractionLog(guild, record) {
  const channelId =
    record.logChannelId || config.infractionLogChannelId;

  const channel = await guild.channels.fetch(channelId);

  if (
    !channel?.isTextBased() ||
    typeof channel.send !== "function"
  ) {
    throw new Error(
      "The infraction log channel cannot receive messages."
    );
  }

  const embed = infractionEmbed(record);

  if (record.threadId) {
    embed.addFields({
      name: "Forum Post",
      value:
        `[View forum post](https://discord.com/channels/` +
        `${guild.id}/${record.threadId})`,
    });
  }

  const payload = {
    embeds: [embed],
    allowedMentions,
  };

  if (record.logMessageId) {
    const message = await channel.messages.fetch(
      record.logMessageId
    );

    if (message.author.id !== client.user.id) {
      throw new Error(
        "The saved infraction log message is not owned by this bot."
      );
    }

    await message.edit(payload);
  } else {
    const message = await channel.send(payload);

    record.logChannelId = channel.id;
    record.logMessageId = message.id;

    saveInfractions();
  }
}

function checkRankRestrictions(memberId, roleId) {
  const active = infractions.filter(
    (record) =>
      record.memberId === memberId &&
      !record.revoked
  );

  const blacklist = active.find(
    (record) =>
      record.type === "Rank Blacklist" &&
      record.blacklistedRoleId === roleId
  );

  if (blacklist) {
    throw new Error(
      `This member is blacklisted from that rank. Revoke infraction ${blacklist.id} before assigning it.`
    );
  }

  if (config.rankRoleIds.includes(roleId)) {
    const lock = active.find(
      (record) => record.type === "Rank Lock"
    );

    if (lock) {
      throw new Error(
        `This member's staff rank is locked. Revoke infraction ${lock.id} before changing it.`
      );
    }
  }
}

function checkStaffTarget(actor, target, guild) {
  if (
    actor.id === target.id ||
    target.user.bot ||
    target.id === guild.ownerId
  ) {
    throw new Error(
      "You cannot perform this action on yourself, a bot, or the server owner."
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
}

async function sendRoleLog(
  title,
  actor,
  target,
  role,
  reason,
  previousRanks
) {
  if (title !== "Staff Promotion") return [];

  const embed = createPanel(title, reason, 0x2ecc71)
    .addFields(
      {
        name: "Staff Member",
        value: `<@${target.id}>`,
      },
      {
        name: "Assigned Role",
        value: `<@&${role.id}>`,
      },
      {
        name: "Issued By",
        value: `<@${actor.id}>`,
      }
    );

  if (previousRanks.length > 0) {
    embed.addFields({
      name: "Removed Staff Ranks",
      value: previousRanks
        .map((rank) => `<@&${rank.id}>`)
        .join(", "),
    });
  }

  const channelIds = [
    "1555987533278482463",
    "1555984503288369293",
  ];

  const failedChannels = [];

  for (const channelId of channelIds) {
    try {
      const channel = await target.guild.channels.fetch(
        channelId
      );

      if (
        !channel?.isTextBased() ||
        typeof channel.send !== "function"
      ) {
        throw new Error(
          "The log channel cannot receive messages."
        );
      }

      await channel.send({
        embeds: [embed],
        allowedMentions,
      });
    } catch (error) {
      console.error(
        `Role log failed in ${channelId}:`,
        error
      );

      failedChannels.push(channelId);
    }
  }

  return failedChannels;
}

client.once(Events.ClientReady, (readyClient) => {
  const operationalTime = new Date().toLocaleTimeString([], {
    hour: "numeric",
    minute: "2-digit",
  });
  readyClient.user.setActivity(
    `Fully Operational as of ${operationalTime}`
  );

  console.log(`Logged in as ${readyClient.user.tag}`);
  console.log("FSS Bot is online.");
  console.log("Staff commands are active.");
  console.log("Ticket commands and buttons are active.");
  console.log("Selected-rank promotions are enabled.");
  console.log("Promotions post to both configured channels.");
});

const tempRoles = require("./temproles")(client, { activeActions, checkRankRestrictions });

async function handleStaffCommand(interaction) {
  if (interaction.commandName === "stafflink") {
    if (client.fssERLC) {
      return client.fssERLC.handleLink(interaction);
    }

    return interaction.reply({
      content: "ERLC integration is not active. Use the bot running with website.js.",
      allowedMentions: { parse: [] }
    });
  }

  if (await tempRoles.handle(interaction)) return;

  const supportedCommands = [
    "infraction",
    "infractions",
    "revokeinfraction",
    "promote",
    "giverole",
  ];

  if (!supportedCommands.includes(interaction.commandName)) {
    await interaction.reply({
      embeds: [
        createPanel(
          "Unknown Command",
          "Register the current commands again.",
          0xe74c3c
        ),
      ],
      allowedMentions,
    });

    return;
  }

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

  await interaction.deferReply();

  let actionKey;
  let actionLocked = false;

  try {
    const guild = interaction.guild;

    const actor = await guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });

    const infractionCommands = [
      "infraction",
      "infractions",
      "revokeinfraction",
    ];

    const permittedRoles = infractionCommands.includes(
      interaction.commandName
    )
      ? config.infractionRoleIds
      : config.authorizedRoleIds;

    if (!hasAny(actor, permittedRoles)) {
      throw new Error(
        "You do not have an authorized role for this command."
      );
    }

    let record;
    let memberId;

    if (interaction.commandName === "revokeinfraction") {
      const recordId = interaction.options
        .getString("record_id", true)
        .trim();

      record = infractions.find(
        (entry) => entry.id === recordId
      );

      if (!record) {
        throw new Error(
          "Record not found. Copy the complete Record ID from /infractions."
        );
      }

      memberId = record.memberId;
    } else {
      memberId = interaction.options.getUser(
        "member",
        true
      ).id;
    }

    if (interaction.commandName === "infractions") {
      const memberRecords = infractions
        .filter((entry) => entry.memberId === memberId)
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
          memberRecords.length > 0
            ? `No records on page ${page}. There are ${totalPages} pages.`
            : `<@${memberId}> has no recorded infractions.`
        );

        return;
      }

      const activeCount = memberRecords.filter(
        (entry) => !entry.revoked
      ).length;

      const summary = createPanel(
        "Staff Infraction History",
        `Records for <@${memberId}>.`
      ).addFields(
        {
          name: "Active",
          value: String(activeCount),
          inline: true,
        },
        {
          name: "Revoked",
          value: String(
            memberRecords.length - activeCount
          ),
          inline: true,
        },
        {
          name: "Page",
          value: `${page} of ${totalPages}`,
          inline: true,
        }
      );

      const embeds = pageRecords.map((entry) => {
        const embed = infractionEmbed(entry);

        if (entry.threadId) {
          embed.addFields({
            name: "Forum Post",
            value:
              `[View post](https://discord.com/channels/` +
              `${guild.id}/${entry.threadId})`,
          });
        }

        return embed;
      });

      await interaction.editReply({
        embeds: [summary, ...embeds],
        allowedMentions,
      });

      return;
    }

    actionKey = `${guild.id}:${memberId}`;

    if (activeActions.has(actionKey)) {
      throw new Error(
        "Another action is running for this member. Try again shortly."
      );
    }

    activeActions.add(actionKey);
    actionLocked = true;

    const reason = interaction.options.getString(
      "reason",
      true
    );

    if (interaction.commandName === "revokeinfraction") {
      if (record.revoked) {
        throw new Error(
          "This infraction is already revoked."
        );
      }

      if (record.memberId === actor.id) {
        throw new Error(
          "You cannot revoke your own infraction."
        );
      }

      let target;

      try {
        target = await guild.members.fetch({
          user: memberId,
          force: true,
        });
      } catch (error) {
        if (error.code !== 10007) throw error;
      }

      if (target) {
        checkStaffTarget(actor, target, guild);
      } else if (memberId === guild.ownerId) {
        throw new Error(
          "You cannot revoke a record for the server owner."
        );
      }

      const originalRecord = { ...record };

      record.revoked = true;
      record.revokedBy = actor.id;
      record.revocationReason = reason;
      record.revokedAt = new Date().toISOString();

      try {
        saveInfractions();
      } catch (error) {
        for (const key of Object.keys(record)) {
          delete record[key];
        }

        Object.assign(record, originalRecord);
        throw error;
      }

      let forumNotice = "";

      if (record.threadId) {
        try {
          const thread = await guild.channels.fetch(
            record.threadId
          );

          if (!thread?.isThread()) {
            throw new Error(
              "Original forum post not found."
            );
          }

          if (thread.archived) {
            await thread.setArchived(
              false,
              `Infraction revoked by ${actor.id}`
            );
          }

          const starter =
            await thread.fetchStarterMessage();

          if (
            !starter ||
            starter.author.id !== client.user.id
          ) {
            throw new Error(
              "The original bot message could not be edited."
            );
          }

          await starter.edit({
            embeds: [infractionEmbed(record)],
            allowedMentions,
          });

          if (!thread.name.startsWith("[REVOKED]")) {
            await thread.setName(
              `[REVOKED] ${thread.name}`.slice(0, 100)
            ).catch(() => {});
          }
        } catch (error) {
          console.error(
            "Forum revocation update failed:",
            error
          );

          forumNotice =
            "\n\nThe saved record was revoked, but the original forum post could not be updated. Check the post and bot permissions manually.";
        }
      } else {
        forumNotice =
          "\n\nThis record has no saved forum post link.";
      }

      try {
        await syncInfractionLog(guild, record);
      } catch (error) {
        console.error(
          "Infraction channel revocation update failed:",
          error
        );

        forumNotice +=
          "\n\nThe record was revoked, but the text-channel log could not be updated. Check bot permissions and logs.";
      }

      await replyPanel(
        interaction,
        "Infraction Revoked",
        reason + forumNotice,
        forumNotice ? 0xf39c12 : 0x2ecc71,
        [
          {
            name: "Staff Member",
            value: `<@${memberId}>`,
          },
          {
            name: "Original Type",
            value: record.type,
          },
          {
            name: "Revoked By",
            value: `<@${actor.id}>`,
          },
          {
            name: "Record ID",
            value: record.id,
          },
        ]
      );

      return;
    }

    const target = await guild.members.fetch({
      user: memberId,
      force: true,
    });

    if (interaction.commandName === "infraction") {
      checkStaffTarget(actor, target, guild);

      const infractionType =
        interaction.options.getString("type", true);

      const restrictedRank =
        interaction.options.getRole("rank");

      const validTypes = [
        "Warning",
        "Strike",
        "Suspension",
        "Other",
        "Rank Blacklist",
        "Rank Lock",
      ];

      if (!validTypes.includes(infractionType)) {
        throw new Error(
          "Invalid infraction type. Register the updated commands."
        );
      }

      if (infractionType === "Rank Blacklist") {
        if (!restrictedRank) {
          throw new Error(
            "Choose the rank to blacklist using the rank option."
          );
        }

        if (
          !config.rankRoleIds.includes(restrictedRank.id) &&
          restrictedRank.id !== "1555723804519563314"
        ) {
          throw new Error(
            "Choose a configured staff rank or the Staff Team role."
          );
        }
      } else if (restrictedRank) {
        throw new Error(
          "The rank option is only used for Rank Blacklist."
        );
      }

      const proof = interaction.options.getAttachment(
        "proof"
      );

      if (!proof) {
        throw new Error(
          "A screenshot or clip is required before issuing an infraction."
        );
      }

      if (
        !/^(image|video)\//.test(
          proof.contentType || ""
        )
      ) {
        throw new Error(
          "Proof must be an image or video attachment."
        );
      }

      const maxBytes = Math.min(
        interaction.attachmentSizeLimit ||
          10 * 1024 * 1024,
        25 * 1024 * 1024
      );

      if (proof.size > maxBytes) {
        throw new Error(
          "Proof is too large. Upload a smaller screenshot or clip."
        );
      }

      const response = await fetch(proof.url, {
        signal: AbortSignal.timeout(30000),
      });

      if (!response.ok) {
        throw new Error(
          "Could not download the proof. No infraction was issued."
        );
      }

      const proofBytes = Buffer.from(
        await response.arrayBuffer()
      );

      if (proofBytes.length > maxBytes) {
        throw new Error(
          "Proof exceeds the upload limit."
        );
      }

      const proofName =
        "evidence" +
        (
          path.extname(proof.name || "") || ".bin"
        ).replace(/[^a-zA-Z0-9.]/g, "");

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
          "infractionForumId must point to a Forum channel."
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
          "An infraction forum tag ID is invalid."
        );
      }

      if (
        forum.flags.has(
          ChannelFlagsBitField.Flags.RequireTag
        ) &&
        tagIds.length === 0
      ) {
        throw new Error(
          "This forum requires a tag. Add its ID to infractionTagIds in config.json."
        );
      }

      const newRecord = {
        id: randomUUID(),
        memberId,
        issuerId: actor.id,
        type: infractionType,
        blacklistedRoleId:
          infractionType === "Rank Blacklist"
            ? restrictedRank.id
            : null,
        reason,
        date: new Date().toISOString(),
        threadId: null,
        revoked: false,
        proofUrl: proof.url,
        proofName,
        proofBy: actor.id,
      };

      let post;

      try {
        post = await forum.threads.create({
          name: (
            `${newRecord.type} | ${target.user.username} | ` +
            newRecord.id.slice(0, 8)
          ).slice(0, 100),
          appliedTags: tagIds,
          message: {
            embeds: [infractionEmbed(newRecord)],
            files: [
              {
                attachment: proofBytes,
                name: proofName,
              },
            ],
            allowedMentions,
          },
        });
      } catch (error) {
        console.error("Forum post failed:", error);

        await replyPanel(
          interaction,
          "Infraction Not Issued",
          "The forum post or evidence upload failed. No infraction was saved. Check forum permissions and upload limits.",
          0xf39c12,
          [
            {
              name: "Record ID",
              value: newRecord.id,
            },
          ]
        );

        return;
      }

      newRecord.threadId = post.id;

      try {
        const starter =
          await post.fetchStarterMessage();

        const uploaded =
          starter?.attachments.first();

        if (!uploaded) {
          throw new Error(
            "Evidence attachment missing from forum post."
          );
        }

        newRecord.proofUrl = uploaded.url;

        await starter.edit({
          embeds: [infractionEmbed(newRecord)],
          allowedMentions,
        });
      } catch (error) {
        await post.delete(
          "Incomplete evidence post"
        ).catch(() => {});

        throw new Error(
          "Could not confirm the evidence post. No infraction was saved. Check the forum for an incomplete post before retrying."
        );
      }

      infractions.push(newRecord);

      try {
        saveInfractions();
      } catch (error) {
        infractions = infractions.filter(
          (entry) => entry.id !== newRecord.id
        );

        console.error(
          "Forum link save failed:",
          error
        );

        await replyPanel(
          interaction,
          "Forum Posted — Record Save Failed",
          `[The evidence post was created](${post.url}), but the infraction could not be saved. Check disk access and review that post before retrying.`,
          0xf39c12,
          [
            {
              name: "Record ID",
              value: newRecord.id,
            },
          ]
        );

        return;
      }

      let channelNotice = "";

      try {
        await syncInfractionLog(guild, newRecord);
      } catch (error) {
        console.error(
          "Infraction text-channel log failed:",
          error
        );

        channelNotice =
          "\n\nThe infraction and proof were saved in the forum, but the text-channel log or its saved message link failed. Check bot permissions and logs; do not issue the infraction again.";
      }

      await replyPanel(
        interaction,
        "Infraction Logged",
        reason + channelNotice,
        channelNotice ? 0xf39c12 : 0xe74c3c,
        [
          {
            name: "Staff Member",
            value: `<@${memberId}>`,
          },
          {
            name: "Type",
            value: newRecord.type,
          },
          {
            name: "Issued By",
            value: `<@${actor.id}>`,
          },
          {
            name: "Forum Post",
            value: `[View infraction](${post.url})`,
          },
          {
            name: "Record ID",
            value: newRecord.id,
          },
        ]
      );

      return;
    }

    await guild.roles.fetch();

    const bot = await guild.members.fetchMe();

    if (
      !bot.permissions.has(
        PermissionFlagsBits.ManageRoles
      )
    ) {
      throw new Error(
        "The bot needs Manage Roles permission."
      );
    }

    const managerRole = guild.roles.cache.get(
      config.managerRoleId
    );

    let assignedRole;
    let previousRanks = [];

    if (interaction.commandName === "promote") {
      // FSS rank fixes v1
      // Preserve array positions so configured rank order stays intact.
      // Staff Team is a shared role and must never be replaced.
      const ranks = config.rankRoleIds.map((id) =>
        id === "1555723804519563314"
          ? undefined
          : guild.roles.cache.get(id)
      );

      let currentIndex = -1;

      ranks.forEach((role, index) => {
        if (role && target.roles.cache.has(role.id)) {
          currentIndex = index;
        }
      });

      if (currentIndex === -1) {
        throw new Error(
          "Assign the first staff rank with /giverole before promoting."
        );
      }

      const selectedRank = interaction.options.getRole(
        "rank"
      );

      if (!selectedRank) {
        throw new Error(
          "The rank option is missing. Update commands.js and run node deploy-commands.js."
        );
      }

      const selectedIndex =
        config.rankRoleIds.indexOf(selectedRank.id);

      if (selectedIndex === -1) {
        throw new Error(
          "Choose a rank from the configured staff rank list. Group roles cannot be used as promotion ranks."
        );
      }

      if (selectedIndex <= currentIndex) {
        throw new Error(
          "Choose a rank higher than the member's current rank."
        );
      }

      assignedRole = ranks[selectedIndex];

      previousRanks = ranks.filter((role) =>
        role && target.roles.cache.has(role.id)
      );
    } else {
      assignedRole = guild.roles.cache.get(
        interaction.options.getRole("role", true).id
      );
    }

    if (!assignedRole) {
      throw new Error(
        "The selected role no longer exists."
      );
    }

    if (assignedRole.id === "1555720317782065273") {
      throw new Error(
        "Founder cannot be assigned through this bot."
      );
    }

    // Applies to both role commands, including commands run by owners.
    checkRankRestrictions(memberId, assignedRole.id);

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
          ) >= 0 ||
          (
            actor.id !== guild.ownerId &&
            role.comparePositionTo(
              actor.roles.highest
            ) >= 0
          )
      )
    ) {
      throw new Error(
        "A previous rank cannot be removed within the bot's or your role hierarchy."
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
        for (const rank of previousRanks) {
          await target.roles.remove(
            rank,
            auditReason
          );
        }
      } catch (error) {
        try {
          for (const rank of previousRanks) {
            await target.roles.add(
              rank,
              "Restore previous rank after failed promotion"
            );
          }

          await target.roles.remove(
            assignedRole,
            "Rollback failed promotion"
          );
        } catch {
          throw new Error(
            "Promotion partially failed and rollback failed. Check the member's roles manually."
          );
        }

        throw new Error(
          "Previous rank removal failed. The promotion was rolled back."
        );
      }
    }

    const isPromotion =
      interaction.commandName === "promote";

    let logNotice = "";

    try {
      const failedChannels = isPromotion
        ? await sendRoleLog(
            "Staff Promotion",
            actor,
            target,
            assignedRole,
            reason,
            previousRanks
          )
        : [];

      if (failedChannels.length > 0) {
        logNotice =
          "\n\nThe role change succeeded, but posting failed in: " +
          failedChannels
            .map((id) => `<#${id}>`)
            .join(", ") +
          ". Check those channels before repeating the action.";
      }
    } catch (error) {
      console.error("Role logging failed:", error);

      logNotice =
        "\n\nThe role change succeeded, but logging failed. Check Render's logs.";
    }

    const fields = [
      {
        name: "Staff Member",
        value: `<@${memberId}>`,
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
      fields.push({
        name: "Removed Staff Ranks",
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
      fields
    );
  } catch (error) {
    console.error("Command failed:", error);

    await replyPanel(
      interaction,
      "Command Failed",
      error.code
        ? "The action failed. Check bot permissions, role hierarchy, and disk access."
        : error.message,
      0xe74c3c
    ).catch(() => {});
  } finally {
    if (actionLocked) {
      activeActions.delete(actionKey);
    }
  }
}

client.on(Events.InteractionCreate, async (interaction) => {
  try {
    if (await require("./website-access").handle(interaction)) return;
    if (await ticketSystem.handle(interaction)) {
      return;
    }

    if (!interaction.isChatInputCommand()) {
      return;
    }

    await handleStaffCommand(interaction);
  } catch (error) {
    console.error("Interaction error:", error);

    const response = {
      embeds: [
        createPanel(
          "Interaction Failed",
          "The interaction could not be completed. Check the bot's logs and try again.",
          0xe74c3c
        ),
      ],
      allowedMentions,
    };

    if (interaction.deferred || interaction.replied) {
      await interaction.editReply(
        response
      ).catch(() => {});
    } else if (interaction.isRepliable()) {
      await interaction.reply(
        response
      ).catch(() => {});
    }
  }
});

client.on(Events.Error, (error) => {
  console.error("Discord client error:", error);
});

if (!process.env.DISCORD_TOKEN) {
  throw new Error(
    "Set DISCORD_TOKEN in your environment."
  );
}

console.log("[FSS DEBUG] index.js loaded");
console.log("[FSS DEBUG] Discord token present:", Boolean(process.env.DISCORD_TOKEN));

client.on(Events.InteractionCreate, (interaction) => {
  if (interaction.isChatInputCommand()) {
    console.log("[FSS DEBUG] Command received:", interaction.commandName);
  }
});

client.login(process.env.DISCORD_TOKEN).catch((error) => {
  console.error(
    `Login failed: ${error.code || error.name}`
  );

  process.exitCode = 1;
});

module.exports = {
  client,
  handleStaffCommand,
  getInfractions: () => infractions,
};