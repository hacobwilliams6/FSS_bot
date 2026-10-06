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
    .setName("infraction")
    .setDescription("Log a staff infraction and create a forum post")
    .addUserOption(memberOption)
    .addStringOption((option) =>
      option
        .setName("type")
        .setDescription("The type of infraction")
        .setRequired(true)
        .addChoices(
          { name: "Warning", value: "Warning" },
          { name: "Strike", value: "Strike" },
          { name: "Suspension record", value: "Suspension" },
          { name: "Other", value: "Other" }
        )
    )
    .addStringOption(reasonOption),

  new SlashCommandBuilder()
    .setName("infractions")
    .setDescription("View a staff member's recorded infractions")
    .addUserOption(memberOption)
    .addIntegerOption((option) =>
      option
        .setName("page")
        .setDescription("The page to view")
        .setMinValue(1)
    ),

  new SlashCommandBuilder()
    .setName("promote")
    .setDescription("Promote a staff member to their next rank")
    .addUserOption(memberOption)
    .addStringOption(reasonOption),

  new SlashCommandBuilder()
    .setName("giverole")
    .setDescription("Give a member a role within your authority")
    .addUserOption(memberOption)
    .addRoleOption((option) =>
      option
        .setName("role")
        .setDescription("The role to give")
        .setRequired(true)
    )
    .addStringOption(reasonOption),
];

module.exports = commands.map((command) =>
  command.setDMPermission(false).toJSON()
);