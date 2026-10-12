"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { randomUUID } = require("node:crypto");

const {
  Events,
  EmbedBuilder,
  PermissionFlagsBits,
} = require("discord.js");

const config = require("./config.json");
const { hasAny, checkRole } = require("./policy");

function durationMs(input) {
  const value = input
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "");

  if (!/^(\d+[smhdw])+$/.test(value)) {
    throw new Error(
      "Use a duration such as 30m, 12h, 3d, 2w, or 1d12h."
    );
  }

  const units = {
    s: 1000,
    m: 60000,
    h: 3600000,
    d: 86400000,
    w: 604800000,
  };

  let total = 0;

  for (const match of value.matchAll(/(\d+)([smhdw])/g)) {
    total += Number(match[1]) * units[match[2]];
  }

  if (
    !Number.isSafeInteger(total) ||
    total < 1000 ||
    total > 365 * 86400000
  ) {
    throw new Error(
      "Duration must be between 1 second and 365 days."
    );
  }

  return total;
}

module.exports = function enableTempRoles(client, options) {
  const {
    activeActions,
    checkRankRestrictions,
  } = options;

  const folder = path.join(__dirname, "data");
  const file = path.join(folder, "temporary-roles.json");

  fs.mkdirSync(folder, { recursive: true });

  let records = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : [];

  if (
    !Array.isArray(records) ||
    records.some(
      (record) =>
        !record ||
        !/^\d{17,20}$/.test(record.guildId) ||
        !/^\d{17,20}$/.test(record.memberId) ||
        !/^\d{17,20}$/.test(record.roleId) ||
        !Number.isSafeInteger(record.expiresAt)
    )
  ) {
    throw new Error(
      "Invalid temporary role database. Restore a backup."
    );
  }

  function save() {
    fs.writeFileSync(
      file + ".tmp",
      JSON.stringify(records, null, 2)
    );

    fs.renameSync(file + ".tmp", file);
  }

  function forget(record) {
    const previous = records;

    records = records.filter(
      (entry) => entry.id !== record.id
    );

    try {
      save();
    } catch (error) {
      records = previous;
      throw error;
    }
  }

  function panel(title, description, color) {
    return new EmbedBuilder()
      .setTitle(title)
      .setDescription(description)
      .setColor(color)
      .setFooter({
        text: "Florida State Roleplay | Staff Management",
      })
      .setTimestamp();
  }

  async function handle(interaction) {
    if (
      !interaction.isChatInputCommand() ||
      interaction.commandName !== "temprole"
    ) {
      return false;
    }

    await interaction.deferReply();

    let key;
    let locked = false;
    let record;

    try {
      if (interaction.guildId !== config.guildId) {
        throw new Error(
          "This command is only available in the configured server."
        );
      }

      const guild = interaction.guild;

      const actor = await guild.members.fetch({
        user: interaction.user.id,
        force: true,
      });

      if (!hasAny(actor, config.authorizedRoleIds)) {
        throw new Error(
          "You do not have an authorized management role."
        );
      }

      const user = interaction.options.getUser(
        "member",
        true
      );

      key = `${guild.id}:${user.id}`;

      if (activeActions.has(key)) {
        throw new Error(
          "Another action is running for this member. Try again shortly."
        );
      }

      activeActions.add(key);
      locked = true;

      const target = await guild.members.fetch({
        user: user.id,
        force: true,
      });

      const selected = interaction.options.getRole(
        "role",
        true
      );

      await guild.roles.fetch();

      const role = guild.roles.cache.get(selected.id);

      if (!role) {
        throw new Error(
          "The selected role no longer exists."
        );
      }

      if (role.id === "1555720317782065273") {
        throw new Error(
          "Founder cannot be assigned through this bot."
        );
      }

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

      checkRole(
        actor,
        target,
        role,
        bot,
        guild.roles.cache.get(config.managerRoleId),
        config.directorRoleIds,
        guild.ownerId
      );

      checkRankRestrictions(target.id, role.id);

      if (
        records.some(
          (entry) =>
            entry.guildId === guild.id &&
            entry.memberId === target.id &&
            entry.roleId === role.id
        )
      ) {
        throw new Error(
          "This member already has a saved timer for that role. Wait for it to finish."
        );
      }

      if (target.roles.cache.has(role.id)) {
        throw new Error(
          "This member already has the role. Existing roles cannot be turned into temporary roles."
        );
      }

      const duration = durationMs(
        interaction.options.getString("duration", true)
      );

      const reason = interaction.options.getString(
        "reason",
        true
      );

      record = {
        id: randomUUID(),
        guildId: guild.id,
        memberId: target.id,
        roleId: role.id,
        issuerId: actor.id,
        reason,
        createdAt: Date.now(),
        expiresAt: Date.now() + duration,
        status: "pending",
        attempts: 0,
      };

      // Save the removal intent before adding the role.
      records.push(record);

      try {
        save();
      } catch (error) {
        records = records.filter(
          (entry) => entry.id !== record.id
        );

        record = null;

        throw new Error(
          "Could not save the role timer. No role was added. Check the persistent disk."
        );
      }

      try {
        await target.roles.add(
          role.id,
          `Temporary role by ${actor.id}: ${reason}`.slice(
            0,
            512
          )
        );
      } catch (error) {
        // Discord might have accepted the role before
        // a network error reached the bot.
        const fresh = await guild.members.fetch({
          user: target.id,
          force: true,
        }).catch(() => null);

        if (
          fresh &&
          !fresh.roles.cache.has(role.id)
        ) {
          forget(record);
          record = null;

          throw new Error(
            "The role could not be added. Check bot permissions and hierarchy."
          );
        }

        throw new Error(
          "Could not confirm the role assignment. The saved timer remains for safety. Check the member's roles before retrying."
        );
      }

      record.status = "active";

      let notice = "";

      try {
        save();
      } catch (error) {
        console.error(
          "Temporary role activation save failed:",
          error
        );

        notice =
          "\n\nThe role was added. Its removal intent was already saved, but the final status update failed. Check disk access.";
      }

      const expires = Math.floor(
        record.expiresAt / 1000
      );

      const embed = panel(
        "Temporary Role Added",
        reason + notice,
        notice ? 0xf39c12 : 0x2ecc71
      ).addFields(
        {
          name: "Member",
          value: `<@${target.id}>`,
          inline: true,
        },
        {
          name: "Role",
          value: `<@&${role.id}>`,
          inline: true,
        },
        {
          name: "Issued By",
          value: `<@${actor.id}>`,
        },
        {
          name: "Expires",
          value: `<t:${expires}:F> (<t:${expires}:R>)`,
        },
        {
          name: "Timer ID",
          value: record.id,
        }
      );

      await interaction.editReply({
        embeds: [embed],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      console.error(
        "Temporary role command failed:",
        error
      );

      await interaction.editReply({
        embeds: [
          panel(
            "Temporary Role Failed",
            error.message,
            0xe74c3c
          ),
        ],
        allowedMentions: { parse: [] },
      }).catch(() => {});
    } finally {
      if (locked) {
        activeActions.delete(key);
      }
    }

    return true;
  }

  let running = false;

  async function processExpired() {
    if (running || !client.isReady()) return;

    running = true;

    try {
      for (const record of [...records]) {
        if (
          record.expiresAt > Date.now() ||
          (record.nextAttemptAt || 0) > Date.now()
        ) {
          continue;
        }

        const key =
          `${record.guildId}:${record.memberId}`;

        if (activeActions.has(key)) continue;

        activeActions.add(key);

        try {
          const guild = await client.guilds.fetch(
            record.guildId
          );

          const role = await guild.roles.fetch(
            record.roleId
          );

          if (!role) {
            forget(record);
            continue;
          }

          let member;

          try {
            member = await guild.members.fetch({
              user: record.memberId,
              force: true,
            });
          } catch (error) {
            if (error.code === 10007) {
              forget(record);
              continue;
            }

            throw error;
          }

          if (!member.roles.cache.has(record.roleId)) {
            forget(record);
            continue;
          }

          const bot = await guild.members.fetchMe();

          if (
            !bot.permissions.has(
              PermissionFlagsBits.ManageRoles
            ) ||
            role.managed ||
            !member.manageable ||
            role.comparePositionTo(
              bot.roles.highest
            ) >= 0
          ) {
            throw new Error(
              "Cannot remove expired role. Check Manage Roles and bot role hierarchy."
            );
          }

          await member.roles.remove(
            record.roleId,
            `Temporary role expired. Timer ${record.id}`
          );

          forget(record);

          console.log(
            `Temporary role expired: ${record.roleId} removed from ${record.memberId}`
          );
        } catch (error) {
          record.attempts =
            (record.attempts || 0) + 1;

          record.lastError = String(
            error.message
          ).slice(0, 500);

          record.nextAttemptAt =
            Date.now() + 60000;

          console.error(
            `Temporary role expiry failed for ${record.memberId}/${record.roleId}; retrying:`,
            error.message
          );

          try {
            save();
          } catch (diskError) {
            console.error(
              "Temporary role retry save failed:",
              diskError
            );
          }
        } finally {
          activeActions.delete(key);
        }
      }
    } finally {
      running = false;
    }
  }

  function start() {
    console.log(
      "Temporary roles are active. Saved timers loaded: " +
      records.length
    );

    for (const record of records) {
      record.nextAttemptAt = 0;
    }

    void processExpired().catch((error) => {
      console.error(
        "Temporary role scheduler failed:",
        error
      );
    });
  }

  if (client.isReady()) {
    start();
  } else {
    client.once(Events.ClientReady, start);
  }

  setInterval(() => {
    void processExpired().catch((error) => {
      console.error(
        "Temporary role scheduler failed:",
        error
      );
    });
  }, 15000).unref();

  return { handle, processExpired };
};

module.exports.durationMs = durationMs;