require("dotenv").config();

const { REST, Routes } = require("discord.js");
const config = require("./config.json");
const commands = require("./commands");

async function deployCommands() {
  if (!process.env.DISCORD_TOKEN || !process.env.CLIENT_ID) {
    console.error("Add DISCORD_TOKEN and CLIENT_ID to .env.");
    return;
  }

  const rest = new REST({ version: "10" }).setToken(
    process.env.DISCORD_TOKEN
  );

  try {
    console.log("Registering FSS Bot commands...");

    await rest.put(
      Routes.applicationGuildCommands(
        process.env.CLIENT_ID,
        config.guildId
      ),
      { body: commands }
    );

    console.log(
      "Registered /infraction, /infractions, /promote, and /giverole."
    );
  } catch (error) {
    console.error(
      `Registration failed: ${error.code || error.name}`
    );
    console.error(
      "Check your token, Application ID, and bot server access."
    );
  }
}

deployCommands();