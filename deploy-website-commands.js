require("dotenv").config();

const {
  REST,
  Routes,
  SlashCommandBuilder,
  PermissionFlagsBits,
} = require("discord.js");

async function main() {
  const appId =
    process.env.CLIENT_ID ||
    process.env.DISCORD_CLIENT_ID;

  if (!process.env.DISCORD_TOKEN || !appId) {
    throw new Error(
      "Set DISCORD_TOKEN and CLIENT_ID " +
      "(or DISCORD_CLIENT_ID)."
    );
  }

  const rest = new REST({ version: "10" }).setToken(
    process.env.DISCORD_TOKEN
  );

  for (const name of ["websiteban", "websiteunban"]) {
    const command = new SlashCommandBuilder()
      .setName(name)
      .setDescription(
        name === "websiteban"
          ? "Ban a Discord account from the website"
          : "Remove a website account ban"
      )
      .setDMPermission(false)
      .setDefaultMemberPermissions(
        PermissionFlagsBits.Administrator
      )
      .addStringOption((option) =>
        option
          .setName("account_id")
          .setDescription(
            "Discord account ID, including users outside this server"
          )
          .setRequired(true)
          .setMinLength(17)
          .setMaxLength(20)
      )
      .addStringOption((option) =>
        option
          .setName("reason")
          .setDescription("Reason for this change")
          .setRequired(true)
          .setMaxLength(500)
      );

    await rest.post(
      Routes.applicationGuildCommands(
        appId,
        "1562109717470384261"
      ),
      { body: command.toJSON() }
    );

    console.log(
      "Registered /" + name + " in the logging server."
    );
  }
}

main().catch((error) => {
  console.error("Registration failed:", error.message);
  process.exitCode = 1;
});