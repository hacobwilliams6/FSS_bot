const fs = require("node:fs");
const path = require("node:path");

const {
  ChannelType,
  PermissionFlagsBits,
  MessageFlags,
  EmbedBuilder,
  ActionRowBuilder,
  ButtonBuilder,
  StringSelectMenuBuilder,
  ButtonStyle,
  AttachmentBuilder,
  SlashCommandBuilder,
  ModalBuilder,
  TextInputBuilder,
  TextInputStyle,
} = require("discord.js");

const staffConfig = require("./config.json");

const settings = {
  panelChannelId: "1556148394156757033",
  logsChannelId: "1556149167288614932",

  supportRoleIds: [
    "1556149339577909359",
  ],

  higherUpRoleIds: [
    "1555794061598793779",
    "1556085879238295692",
    "1555789299910443068",
  ],

  departments: {
    "1556240000708780132": {name: "General Support", key: "general", staffRoleIds: ["1556149339577909359"]},
    "1557450469033508874": {name: "Department Issues", key: "department", staffRoleIds: ["1556149339577909359"]},
    "1556387598010949742": {name: "Administrative", key: "administrative", staffRoleIds: ["1556149339577909359"]},
    "1556388052065058927": {
      name: "Staff Reports", key: "reports", logsChannelId: "1557493101969416294",
      staffRoleIds: ["1556353609459966052", "1556353659502333982", "1556354058476851305", "1556511188920176771", "1556354143197860051"]
    },
  },
};

const folder = path.join(__dirname, "data");
const file = path.join(folder, "tickets.json");

fs.mkdirSync(folder, { recursive: true });

let tickets = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file, "utf8"))
  : {};

if (
  !tickets ||
  typeof tickets !== "object" ||
  Array.isArray(tickets)
) {
  throw new Error(
    "Invalid tickets database. Restore a backup of data/tickets.json."
  );
}

const locks = new Set();
const noMentions = { parse: [] };

function save() {
  fs.writeFileSync(
    file + ".tmp",
    JSON.stringify(tickets, null, 2)
  );

  fs.renameSync(file + ".tmp", file);
}

function panel(title, description, color = 0x3498db) {
  return new EmbedBuilder()
    .setTitle(title)
    .setDescription(description)
    .setColor(color)
    .setFooter({
      text: "Florida State Roleplay | Support",
    })
    .setTimestamp();
}

function hasRole(member, ids) {
  return ids.some((id) => member.roles.cache.has(id));
}

function isManagement(member) {
  return hasRole(member, staffConfig.authorizedRoleIds);
}

function canSupport(member, ticket) {
  return (
    isManagement(member) ||
    hasRole(
      member,
      ticket.staffRoleIds || settings.supportRoleIds
    )
  );
}

function controls() {
  return new ActionRowBuilder().addComponents(
    new ButtonBuilder()
      .setCustomId("fss_ticket:claim")
      .setLabel("Claim")
      .setStyle(ButtonStyle.Primary),

    new ButtonBuilder().setCustomId("fss_ticket:release").setLabel("Release").setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("fss_ticket:closerequest")
      .setLabel("Request Close")
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("fss_ticket:transcript")
      .setLabel("Transcript")
      .setStyle(ButtonStyle.Secondary),

    new ButtonBuilder()
      .setCustomId("fss_ticket:close")
      .setLabel("Close")
      .setStyle(ButtonStyle.Danger)
  );
}

async function reply(interaction, title, description) {
  await interaction.editReply({
    embeds: [panel(title, description)],
    allowedMentions: noMentions,
  });
}

async function announce(channel, title, description) {
  await channel.send({
    embeds: [panel(title, description)],
    allowedMentions: noMentions,
  });
}

async function log(guild, title, description, files = [], ticket = {}) {
  const channel = await guild.channels.fetch(
    ticket.logsChannelId || settings.logsChannelId
  );

  if (
    !channel?.isTextBased() ||
    typeof channel.send !== "function"
  ) {
    throw new Error(
      "The ticket log channel is unavailable."
    );
  }

  return channel.send({
    embeds: [panel(title, description)],
    files,
    allowedMentions: noMentions,
  });
}

function overwrites(guild, ticket) {
  const allow = [
    PermissionFlagsBits.ViewChannel,
    PermissionFlagsBits.SendMessages,
    PermissionFlagsBits.ReadMessageHistory,
    PermissionFlagsBits.AttachFiles,
    PermissionFlagsBits.EmbedLinks,
  ];

  const permissions = new Map();

  // Type 0: role.
  permissions.set(guild.id, {
    id: guild.id,
    type: 0,
    deny: [PermissionFlagsBits.ViewChannel],
  });

  const roleIds = [
    ...(ticket.staffRoleIds || settings.supportRoleIds),
    ...staffConfig.authorizedRoleIds,
  ];

  for (const id of new Set(roleIds)) {
    if (id === guild.id) continue;

    permissions.set(id, {
      id,
      type: 0,
      allow,
    });
  }

  // Type 1: member.
  const memberIds = [
    guild.client.user.id,
    ticket.ownerId,
    ...(ticket.participants || []),
  ];

  // Preserve the claimant's channel access when moving.
  // Command authorization still requires a support or MGT role.
  if (ticket.claimedBy) {
    memberIds.push(ticket.claimedBy);
  }

  for (const id of new Set(memberIds)) {
    permissions.set(id, {
      id,
      type: 1,
      allow,
    });
  }

  return [...permissions.values()];
}

async function transcript(channel, ticket) {
  const messages = [];
  let before;

  while (true) {
    const batch = await channel.messages.fetch({
      limit: 100,
      ...(before ? { before } : {}),
    });

    if (!batch.size) break;

    messages.push(...batch.values());
    before = batch.last().id;
  }

  messages.sort((a, b) => {
    const difference =
      a.createdTimestamp - b.createdTimestamp;

    if (difference !== 0) return difference;
    if (a.id === b.id) return 0;

    return BigInt(a.id) < BigInt(b.id) ? -1 : 1;
  });

  const lines = [
    "Florida State Roleplay — Ticket Transcript",
    `Channel: ${channel.name} (${channel.id})`,
    `Opened by: ${ticket.ownerId}`,
    `Claimed by: ${ticket.claimedBy || "Unclaimed"}`,
    `Generated: ${new Date().toISOString()}`,
    "",
  ];

  for (const message of messages) {
    lines.push(
      `[${message.createdAt.toISOString()}] ` +
      `${message.author.tag} (${message.author.id})`
    );

    if (message.content) {
      lines.push(message.content);
    }

    for (const embed of message.embeds) {
      if (embed.title) {
        lines.push(`Embed title: ${embed.title}`);
      }

      if (embed.description) {
        lines.push(embed.description);
      }

      for (const field of embed.fields || []) {
        lines.push(`${field.name}: ${field.value}`);
      }
    }

    for (const attachment of message.attachments.values()) {
      lines.push(
        `Attachment: ${attachment.name} — ${attachment.url}`
      );
    }

    if (message.editedAt) {
      lines.push(
        `Edited: ${message.editedAt.toISOString()}`
      );
    }

    lines.push("");
  }

  return new AttachmentBuilder(
    Buffer.from(lines.join("\n"), "utf8"),
    {
      name: `ticket-${channel.id}.txt`,
    }
  );
}

const command = new SlashCommandBuilder()
  .setName("ticket")
  .setDescription("Manage support tickets")
  .setDMPermission(false)

  .addSubcommand((sub) =>
    sub
      .setName("panel")
      .setDescription("Post the ticket opening panel")
  )

  .addSubcommand((sub) =>
    sub
      .setName("claim")
      .setDescription("Claim this ticket")
  )

  .addSubcommand(sub => sub.setName("release").setDescription("Release your claimed ticket"))
  .addSubcommand(sub => sub.setName("greet").setDescription("Introduce yourself to the ticket opener").addStringOption(o => o.setName("message").setDescription("Optional brief welcome message").setMaxLength(500)))

  .addSubcommand((sub) =>
    sub
      .setName("rename")
      .setDescription("Rename your claimed ticket")
      .addStringOption((option) =>
        option
          .setName("name")
          .setDescription("New ticket name")
          .setRequired(true)
          .setMaxLength(80)
      )
  )

  .addSubcommand((sub) =>
    sub
      .setName("move")
      .setDescription("Move this ticket to an approved category")
      .addChannelOption((option) =>
        option
          .setName("category")
          .setDescription("Approved ticket category")
          .addChannelTypes(ChannelType.GuildCategory)
          .setRequired(true)
      )
  )

  .addSubcommand((sub) =>
    sub
      .setName("higherup")
      .setDescription("Request assistance from higher-ups")
      .addStringOption((option) =>
        option
          .setName("reason")
          .setDescription("Why assistance is needed")
          .setRequired(true)
          .setMaxLength(1000)
      )
  )

  .addSubcommand((sub) =>
    sub
      .setName("add")
      .setDescription("Add someone to this ticket")
      .addUserOption((option) =>
        option
          .setName("member")
          .setDescription("Member to add")
          .setRequired(true)
      )
  )

  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Remove an added ticket participant")
      .addUserOption((option) =>
        option
          .setName("member")
          .setDescription("Participant to remove")
          .setRequired(true)
      )
  )

  .addSubcommand((sub) =>
    sub
      .setName("closerequest")
      .setDescription("Ask the ticket opener to approve closing")
  )

  .addSubcommand((sub) =>
    sub
      .setName("transcript")
      .setDescription("Save this ticket's transcript to the logs")
  )

  .addSubcommand((sub) =>
    sub
      .setName("close")
      .setDescription("Save a transcript and close this ticket")
      .addStringOption((option) =>
        option
          .setName("reason")
          .setDescription("Reason for closing")
          .setMaxLength(1000)
      )
  )
  .toJSON();

async function handle(interaction) {
  const slash =
    interaction.isChatInputCommand() &&
    interaction.commandName === "ticket";

  const button =
    interaction.isButton() &&
    interaction.customId.startsWith("fss_ticket:");

  const modal = interaction.isModalSubmit() && interaction.customId.startsWith("fss_ticket:submit:");
  const selection = interaction.isStringSelectMenu?.() &&
    interaction.customId === "fss_ticket:select";

  if (!slash && !button && !modal && !selection) return false;

  if (selection || (button && (interaction.customId === "fss_ticket:open" || interaction.customId.startsWith("fss_ticket:open:")))) {
    if (interaction.guildId !== staffConfig.guildId || interaction.channelId !== settings.panelChannelId) {
      await interaction.reply({content: "Use the official ticket panel.", flags: MessageFlags.Ephemeral});
      return true;
    }
    const key = selection ? interaction.values[0] : interaction.customId.split(":")[2] || "general";
    const department = Object.values(settings.departments).find(d => d.key === key);
    if (!department) {
      await interaction.reply({content: "Unknown ticket type.", flags: MessageFlags.Ephemeral});
      return true;
    }
    const form = new ModalBuilder().setCustomId(`fss_ticket:submit:${key}`).setTitle(department.name);
    form.addComponents(new ActionRowBuilder().addComponents(new TextInputBuilder()
      .setCustomId("problem").setLabel("Describe your problem")
      .setStyle(TextInputStyle.Paragraph).setRequired(true).setMinLength(10).setMaxLength(3000)));
    await interaction.showModal(form);
    return true;
  }

  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  let lockKey;

  try {
    if (interaction.guildId !== staffConfig.guildId) {
      throw new Error(
        "This bot is configured for a different server."
      );
    }

    const action = modal ? "open" : slash
      ? interaction.options.getSubcommand()
      : interaction.customId.split(":")[1];

    const guild = interaction.guild;

    const member = await guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });

    lockKey =
      action === "open"
        ? `open:${guild.id}:${member.id}`
        : `${guild.id}:${interaction.channelId}`;

    if (locks.has(lockKey)) {
      lockKey = null;

      throw new Error(
        "Another ticket action is running. Try again shortly."
      );
    }

    locks.add(lockKey);

    if (action === "panel") {
      if (!isManagement(member)) {
        throw new Error(
          "Only management can post the ticket panel."
        );
      }

      const destination = await guild.channels.fetch(
        settings.panelChannelId
      );

      if (
        !destination?.isTextBased() ||
        typeof destination.send !== "function"
      ) {
        throw new Error(
          "The ticket panel channel is unavailable."
        );
      }

      const descriptions = {
        general: "Get help with general questions and server issues.",
        department: "Get assistance with a department-related issue.",
        administrative: "Contact support about administrative matters.",
        reports: "Submit a staff report to Internal Affairs.",
      };

      const menu = new StringSelectMenuBuilder()
        .setCustomId("fss_ticket:select")
        .setPlaceholder("Choose a ticket type")
        .setMinValues(1)
        .setMaxValues(1)
        .addOptions(
          Object.values(settings.departments).map((department) => ({
            label: department.name,
            value: department.key,
            description:
              descriptions[department.key] || "Open a support ticket.",
          }))
        );

      const embed = new EmbedBuilder()
        .setColor(0xb91c1c)
        .setTitle("Ticket Support")
        .setDescription(
          "Need help? Open a ticket to contact our support team.\n\n" +
          "**General Support**\nQuestions, help, and general server issues.\n\n" +
          "**Department Issues**\nAssistance with department-related concerns.\n\n" +
          "**Administrative**\nSupport with administrative matters.\n\n" +
          "**Staff Reports**\nReport staff misconduct to Internal Affairs.\n\n" +
          "Choose a ticket type below, then describe your issue in the form. " +
          "Please open only one ticket at a time."
        )
        .setFooter({
          text: "Florida State Roleplay | Support",
        });

      await destination.send({
        embeds: [embed],
        components: [
          new ActionRowBuilder().addComponents(menu),
        ],
        allowedMentions: noMentions,
      });

      await reply(
        interaction,
        "Ticket Panel Posted",
        `The panel was posted in <#${destination.id}>.`
      );

      return true;
    }

    if (action === "open") {
      if (
        interaction.channelId !== settings.panelChannelId
      ) {
        throw new Error(
          "Open tickets from the official ticket panel."
        );
      }

      for (const [id, existing] of Object.entries(tickets)) {
        if (existing.ownerId !== member.id) continue;

        let existingChannel;

        try {
          existingChannel = await guild.channels.fetch(id);
        } catch (error) {
          if (error.code !== 10003) throw error;
        }

        if (existingChannel) {
          throw new Error(
            `You already have a ticket: <#${id}>.`
          );
        }

        delete tickets[id];
        save();
      }

      const selected = Object.entries(settings.departments).find(([, d]) => d.key === interaction.customId.split(":")[2]);
      if (!modal || !selected) throw new Error("Use the ticket form to describe your issue.");
      const [categoryId, department] = selected;
      const problem = interaction.fields.getTextInputValue("problem").trim();
      if (problem.length < 10) throw new Error("Please describe your problem in at least 10 characters.");
      const category = await guild.channels.fetch(categoryId);
      if (category?.type !== ChannelType.GuildCategory) throw new Error("The ticket category is unavailable.");
      const ticket = {
        ownerId: member.id,
        claimedBy: null,
        participants: [],
        staffRoleIds: [...department.staffRoleIds],
        type: department.key,
        categoryId,
        problem,
        logsChannelId: department.logsChannelId || settings.logsChannelId,
        createdAt: new Date().toISOString(),
        closeRequestId: null,
        higherUpRequestedAt: 0,
      };

      const name =
        member.user.username
          .toLowerCase()
          .replace(/[^a-z0-9-]/g, "")
          .slice(0, 35) || "member";

      const channel = await guild.channels.create({
        name: `${department.key}-${name}`,
        parent: categoryId,
        type: ChannelType.GuildText,
        permissionOverwrites: overwrites(guild, ticket),
        reason: `Support ticket opened by ${member.id}`,
      });

      tickets[channel.id] = ticket;

      try {
        save();

        await channel.send({
          content:
            `<@${member.id}> ` +
            ticket.staffRoleIds
              .map((id) => `<@&${id}>`)
              .join(" "),
          embeds: [
            panel(
              department.name,
              `**Opened by:** <@${member.id}>\n\n**Problem:**\n${problem}`
            ),
          ],
          components: [controls()],
          allowedMentions: {
            users: [member.id],
            roles: ticket.staffRoleIds,
          },
        });
      } catch (error) {
        try {
          await channel.delete("Ticket setup failed");

          delete tickets[channel.id];
          save();
        } catch {
          // Keep the record if channel cleanup fails.
        }

        throw error;
      }

      await log(
        guild,
        "Ticket Opened",
        `Opened by <@${member.id}>.\nType: ${department.name}\nChannel: <#${channel.id}>`,
        [], ticket
      ).catch(() => {});

      await reply(
        interaction,
        "Ticket Opened",
        `Your private ticket is ready: <#${channel.id}>.`
      );

      return true;
    }

    let ticket = tickets[interaction.channelId];

    if (!ticket) {
      throw new Error(
        "Use this command inside a bot-created ticket."
      );
    }

    const channel = interaction.channel;
    // Upgrade older tickets already inside the Staff Reports category.
    if (channel.parentId === "1556388052065058927" && ticket.logsChannelId !== "1557493101969416294") {
      const department = settings.departments[channel.parentId];
      const updated = {...ticket, type: "reports", categoryId: channel.parentId,
        staffRoleIds: [...department.staffRoleIds], logsChannelId: department.logsChannelId};
      if (updated.claimedBy) {
        let claimant;
        try { claimant = await guild.members.fetch(updated.claimedBy); }
        catch (error) { if (error.code !== 10007) throw error; }
        if (!claimant || !canSupport(claimant, updated)) updated.claimedBy = null;
      }
      await channel.permissionOverwrites.set(overwrites(guild, updated));
      tickets[channel.id] = updated;
      save();
      ticket = updated;
    }
    const management = isManagement(member);
    const support = canSupport(member, ticket);
    const claimed = ticket.claimedBy === member.id;

    if (action === "release") {
      if (!ticket.claimedBy) throw new Error("This ticket is already unclaimed.");
      if (!claimed && !management) throw new Error("Only the claimant or MGT can release this ticket.");
      const updated = {...ticket, claimedBy: null};
      await channel.permissionOverwrites.set(overwrites(guild, updated));
      tickets[channel.id] = updated;
      try { save(); } catch (error) {
        tickets[channel.id] = ticket;
        await channel.permissionOverwrites.set(overwrites(guild, ticket)).catch(() => {});
        throw error;
      }
      await announce(channel, "Ticket Released", `<@${member.id}> released this ticket. It is available to claim.`);
      await reply(interaction, "Ticket Released", "The ticket is now unclaimed.");
      return true;
    }

    if (action === "claim") {
      if (!support) {
        throw new Error(
          "Only ticket staff can claim tickets."
        );
      }

      if (
        ticket.claimedBy &&
        ticket.claimedBy !== member.id &&
        !management
      ) {
        throw new Error(
          "This ticket is already claimed."
        );
      }

      if (ticket.claimedBy === member.id) {
        await reply(
          interaction,
          "Ticket Already Claimed",
          "You are already handling this ticket."
        );

        return true;
      }

      const previous = ticket.claimedBy;
      ticket.claimedBy = member.id;

      try {
        save();
      } catch (error) {
        ticket.claimedBy = previous;
        throw error;
      }

      await announce(
        channel,
        "Ticket Claimed",
        `<@${member.id}> is handling this ticket.`
      );

      await reply(
        interaction,
        "Ticket Claimed",
        "You are handling this ticket."
      );

      return true;
    }

    if (action === "approve" || action === "decline") {
      if (
        member.id !== ticket.ownerId ||
        !ticket.closeRequestId ||
        interaction.message.id !== ticket.closeRequestId
      ) {
        throw new Error(
          "Only the opener can answer the current close request."
        );
      }

      if (action === "decline") {
        const previousRequest = ticket.closeRequestId;

        ticket.closeRequestId = null;

        try {
          save();
        } catch (error) {
          ticket.closeRequestId = previousRequest;
          throw error;
        }

        await interaction.message.edit({
          components: [],
        });

        await announce(
          channel,
          "Close Request Declined",
          "The ticket will remain open."
        );

        await reply(
          interaction,
          "Ticket Remains Open",
          "You declined the close request."
        );

        return true;
      }

      // Approval continues to the close section.
    } else {
      if (!support) {
        throw new Error(
          "Only authorized ticket staff can use this action."
        );
      }

      if (!claimed && !management) {
        throw new Error(
          "Claim this ticket before managing it."
        );
      }
    }

    if (action === "greet") {
      if (!claimed) throw new Error("Only the person who claimed this ticket can greet the opener.");
      const message = interaction.options.getString("message") ||
        "Thank you for contacting us. I have claimed your ticket and will help you with your issue. Please share any additional details or evidence you have.";
      await channel.send({content: `<@${ticket.ownerId}>`,
        embeds: [panel("Welcome", `Hello! I'm **${member.displayName}**, and I'll be handling your ticket.\n\n${message}`).setThumbnail(member.user.displayAvatarURL())],
        allowedMentions: {users: [ticket.ownerId], roles: []}});
      await reply(interaction, "Greeting Sent", "Your introduction was sent to the ticket opener.");
      return true;
    }

    if (action === "rename") {
      const name = interaction.options
        .getString("name", true)
        .toLowerCase()
        .replace(/[^a-z0-9-]/g, "-")
        .replace(/-+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 80);

      if (!name) {
        throw new Error(
          "Enter a valid channel name."
        );
      }

      await channel.setName(name);

      await reply(
        interaction,
        "Ticket Renamed",
        `The ticket is now named **${name}**.`
      );

      return true;
    }

    if (action === "move") {
      const category = interaction.options.getChannel(
        "category",
        true
      );

      const department =
        settings.departments[category.id];

      if (!department) {
        throw new Error(
          "This category has not been configured as an approved ticket category."
        );
      }

      if ((ticket.logsChannelId === "1557493101969416294" || department.key === "reports") && !management) {
        throw new Error("MGT must approve transfers into or out of Staff Reports.");
      }
      // Keep the claim unless its holder is unauthorized for the destination.
      const updated = {
        ...ticket,
        staffRoleIds: [...department.staffRoleIds],
        categoryId: category.id,
        type: department.key,
        logsChannelId: ticket.logsChannelId === "1557493101969416294"
          ? ticket.logsChannelId : department.logsChannelId || settings.logsChannelId,
      };
      if (updated.claimedBy) {
        let claimant;
        try { claimant = await guild.members.fetch(updated.claimedBy); }
        catch (error) { if (error.code !== 10007) throw error; }
        if (!claimant || !canSupport(claimant, updated)) updated.claimedBy = null;
      }

      const previousParent = channel.parentId;

      const previousOverwrites =
        channel.permissionOverwrites.cache.map(
          (overwrite) => ({
            id: overwrite.id,
            type: overwrite.type,
            allow: overwrite.allow.bitfield,
            deny: overwrite.deny.bitfield,
          })
        );

      let parentChanged = false;

      try {
        await channel.setParent(category.id, {
          lockPermissions: false,
        });

        parentChanged = true;

        await channel.permissionOverwrites.set(
          overwrites(guild, updated)
        );

        tickets[channel.id] = updated;

        try {
          save();
        } catch (error) {
          tickets[channel.id] = ticket;
          throw error;
        }
      } catch (error) {
        if (parentChanged) {
          let rollbackFailed = false;

          try {
            await channel.setParent(previousParent, {
              lockPermissions: false,
            });
          } catch {
            rollbackFailed = true;
          }

          try {
            await channel.permissionOverwrites.set(
              previousOverwrites
            );
          } catch {
            rollbackFailed = true;
          }

          if (rollbackFailed) {
            console.error("Ticket move error:", error);

            throw new Error(
              "The move failed and the previous category or permissions could not be fully restored. Check this ticket manually."
            );
          }
        }

        throw error;
      }

      const claimDescription = updated.claimedBy
        ? `The ticket remains claimed by <@${updated.claimedBy}>.`
        : "The ticket remains unclaimed.";

      await announce(
        channel,
        "Ticket Moved",
        `Moved to **${category.name}**.\n${claimDescription}`
      );

      await reply(
        interaction,
        "Ticket Moved",
        `Moved to **${category.name}**.\n${claimDescription}`
      );

      return true;
    }

    if (action === "higherup") {
      if (
        Date.now() -
          (ticket.higherUpRequestedAt || 0) <
        300000
      ) {
        throw new Error(
          "Wait five minutes between higher-up requests."
        );
      }

      const reason = interaction.options.getString(
        "reason",
        true
      );

      await channel.send({
        content: settings.higherUpRoleIds
          .map((id) => `<@&${id}>`)
          .join(" "),
        embeds: [
          panel(
            "Higher-Up Assistance Requested",
            `Requested by <@${member.id}>.\n\n${reason}`
          ),
        ],
        allowedMentions: {
          roles: settings.higherUpRoleIds,
          users: [],
        },
      });

      ticket.higherUpRequestedAt = Date.now();
      save();

      await reply(
        interaction,
        "Assistance Requested",
        "The configured higher-up roles have been notified."
      );

      return true;
    }

    if (action === "add" || action === "remove") {
      const user = interaction.options.getUser(
        "member",
        true
      );

      if (
        user.id === ticket.ownerId ||
        user.id === guild.client.user.id
      ) {
        throw new Error(
          "The opener and bot cannot be added or removed."
        );
      }

      if (
        action === "remove" &&
        user.id === ticket.claimedBy
      ) {
        throw new Error(
          "You cannot remove the current ticket claimant."
        );
      }

      const updated = {
        ...ticket,
        participants: [...(ticket.participants || [])],
      };

      if (action === "add") {
        await guild.members.fetch(user.id);

        if (updated.participants.includes(user.id)) {
          throw new Error(
            "This member is already an added participant."
          );
        }

        updated.participants.push(user.id);
      } else {
        if (!updated.participants.includes(user.id)) {
          throw new Error(
            "This member is not an added participant."
          );
        }

        updated.participants =
          updated.participants.filter(
            (id) => id !== user.id
          );
      }

      await channel.permissionOverwrites.set(
        overwrites(guild, updated)
      );

      tickets[channel.id] = updated;
      save();

      await announce(
        channel,
        action === "add"
          ? "Participant Added"
          : "Participant Removed",
        `<@${user.id}> was ${
          action === "add" ? "added" : "removed"
        } by <@${member.id}>.` +
          (
            action === "remove"
              ? "\nStaff-role or Administrator access is unaffected."
              : ""
          )
      );

      await reply(
        interaction,
        "Participant Updated",
        "The ticket participant list was updated."
      );

      return true;
    }

    if (action === "closerequest") {
      if (ticket.closeRequestId) {
        throw new Error(
          "A close request is already pending."
        );
      }

      const message = await channel.send({
        content: `<@${ticket.ownerId}>`,
        embeds: [
          panel(
            "Close Request",
            `<@${member.id}> has requested to close this ticket. ` +
            "The ticket opener can approve or decline below."
          ),
        ],
        components: [
          new ActionRowBuilder().addComponents(
            new ButtonBuilder()
              .setCustomId("fss_ticket:approve")
              .setLabel("Approve Close")
              .setStyle(ButtonStyle.Danger),

            new ButtonBuilder()
              .setCustomId("fss_ticket:decline")
              .setLabel("Keep Open")
              .setStyle(ButtonStyle.Secondary)
          ),
        ],
        allowedMentions: {
          users: [ticket.ownerId],
        },
      });

      ticket.closeRequestId = message.id;

      try {
        save();
      } catch (error) {
        ticket.closeRequestId = null;

        await message.delete().catch(() => {});
        throw error;
      }

      await reply(
        interaction,
        "Close Request Sent",
        "The ticket opener has been asked to approve closing."
      );

      return true;
    }

    if (
      action === "transcript" ||
      action === "close" ||
      action === "approve"
    ) {
      const closing = action !== "transcript";

      const reason =
        action === "approve"
          ? "Ticket opener approved the close request."
          : slash && closing
            ? interaction.options.getString("reason") ||
              "Closed by staff."
            : closing
              ? "Closed by staff."
              : "Transcript requested.";

      const attachment = await transcript(
        channel,
        ticket
      );

      // Do not delete the channel unless the transcript
      // was successfully uploaded to the log channel.
      await log(
        guild,
        closing
          ? "Ticket Closure Transcript"
          : "Ticket Transcript",
        `Ticket: ${channel.name} (${channel.id})\n` +
        `Opened by: <@${ticket.ownerId}>\n` +
        `Claimed by: ${
          ticket.claimedBy
            ? `<@${ticket.claimedBy}>`
            : "Unclaimed"
        }\n` +
        `Action by: <@${member.id}>\n` +
        `Reason: ${reason}`,
        [attachment], ticket
      );

      if (!closing) {
        await reply(
          interaction,
          "Transcript Saved",
          `The transcript was saved in <#${ticket.logsChannelId || settings.logsChannelId}>.`
        );

        return true;
      }

      await reply(
        interaction,
        "Closing Ticket",
        "The transcript was saved. This channel is now being closed."
      );

      await channel.delete(
        `Ticket closed by ${member.id}: ${reason}`.slice(0, 512)
      );

      delete tickets[channel.id];
      save();

      return true;
    }

    throw new Error(
      "Unknown ticket action."
    );
  } catch (error) {
    console.error("Ticket error:", error);

    await reply(
      interaction,
      "Ticket Action Failed",
      error.code
        ? "The action failed. Check the detailed error in Render's logs."
        : error.message
    ).catch(() => {});
  } finally {
    if (lockKey) {
      locks.delete(lockKey);
    }
  }

  return true;
}

module.exports = {
  command,
  handle,
};