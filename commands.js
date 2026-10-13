const { SlashCommandBuilder } = require("discord.js");

const memberOption = (option) =>
  option
    .setName("member")
    .setDescription("The staff member")
    .setRequired(true);

const reasonOption = (option) =>
  option
    .setName("reason")
    .setDescription("The reason for this action")
    .setRequired(true)
    .setMaxLength(1000);

const commands = [
  new SlashCommandBuilder()
    .setName("stafflink")
    .setDescription("Management: link a Discord staff member to their Roblox ID")
    .addUserOption(memberOption)
    .addStringOption(option => option
      .setName("roblox_id")
      .setDescription("Numeric Roblox user ID; required unless removing")
      .setMaxLength(16))
    .addBooleanOption(option => option
      .setName("remove")
      .setDescription("Remove this member's existing link")),

  new SlashCommandBuilder()
    .setName("temprole")
    .setDescription("Add a role temporarily and remove it when time expires")
    .addUserOption(memberOption)
    .addRoleOption(option => option
      .setName("role")
      .setDescription("Role to add temporarily")
      .setRequired(true))
    .addStringOption(option => option
      .setName("duration")
      .setDescription("Duration: 30m, 12h, 3d, 2w, or 1d12h")
      .setRequired(true)
      .setMaxLength(32))
    .addStringOption(reasonOption),

  new SlashCommandBuilder()
    .setName("infraction")
    .setDescription("Log a staff infraction with required proof")
    .addUserOption(memberOption)
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("Infraction type")
        .setRequired(true)
        .addChoices(
          { name: "Warning", value: "Warning" },
          { name: "Strike", value: "Strike" },
          {
            name: "Suspension record",
            value: "Suspension",
          },
          { name: "Other", value: "Other" },
          {
            name: "Rank Blacklist",
            value: "Rank Blacklist",
          },
          {
            name: "Rank Lock",
            value: "Rank Lock",
          }
        )
    )
    .addStringOption(reasonOption)
    .addAttachmentOption((option) =>
      option
        .setName("proof")
        .setDescription("Required screenshot or video clip")
        .setRequired(true)
    )
    .addRoleOption((option) =>
      option
        .setName("rank")
        .setDescription(
          "Required for Rank Blacklist: the staff rank to block"
        )
    ),

  new SlashCommandBuilder()
    .setName("infractions")
    .setDescription("View a staff member's infraction history")
    .addUserOption(memberOption)
    .addIntegerOption((option) =>
      option
        .setName("page")
        .setDescription("Page number")
        .setMinValue(1)
    ),

  new SlashCommandBuilder()
    .setName("revokeinfraction")
    .setDescription("Revoke an infraction and update its logs")
    .addStringOption((option) =>
      option
        .setName("record_id")
        .setDescription("The complete Record ID from the infraction")
        .setRequired(true)
    )
    .addStringOption(reasonOption),

  new SlashCommandBuilder()
    .setName("promote")
    .setDescription("Promote a staff member to a selected higher rank")
    .addUserOption(memberOption)
    .addRoleOption((option) =>
      option
        .setName("rank")
        .setDescription("The staff rank to promote this member to")
        .setRequired(true)
    )
    .addStringOption(reasonOption),

  new SlashCommandBuilder()
    .setName("giverole")
    .setDescription("Assign a role within your authority")
    .addUserOption(memberOption)
    .addRoleOption((option) =>
      option
        .setName("role")
        .setDescription("The role to assign")
        .setRequired(true)
    )
    .addStringOption(reasonOption),
];

module.exports = commands.map((command) =>
  command.setDMPermission(false).toJSON()
);

module.exports.push(require("./tickets").command);