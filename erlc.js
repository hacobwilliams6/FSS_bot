"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { Events, EmbedBuilder } = require("discord.js");
const config = require("./config.json");
const { hasAny } = require("./policy");

const ALERT_CHANNEL = "1556394980053098546";
const ALERT_ROLE = "1557847102640627753";

const AFK_MS = 10 * 60000;
const POLL_MS = 15000;
const MOVEMENT = 3;

const ownerRoles = [
  "1555721885583409194",
  "1555721825684557995",
  "1555720423927455824",
  "1555720317782065273",
];

function playerIdentity(value) {
  const match = String(value || "").match(/^(.*):(\d+)$/);

  return match
    ? { name: match[1], id: match[2] }
    : null;
}

function massTarget(command) {
  const parts = String(command || "")
    .trim()
    .split(/\s+/);

  if (
    parts.length < 2 ||
    !parts[0].startsWith(":")
  ) {
    return false;
  }

  const name = parts[0].slice(1).toLowerCase();

  // Broadcast text is not a player selector.
  if (["h", "m", "announce", "log"].includes(name)) {
    return false;
  }

  return parts[1]
    .toLowerCase()
    .split(",")
    .some((target) =>
      target === "all" || target === "others"
    );
}

module.exports = function createERLC(bot, staffRoleIds) {
  const file = path.join(__dirname, "data", "erlc.json");

  fs.mkdirSync(path.dirname(file), {
    recursive: true,
  });

  let stored = fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : {};

  if (
    !stored ||
    typeof stored !== "object" ||
    Array.isArray(stored)
  ) {
    throw new Error("Invalid ERLC database.");
  }

  stored.links ||= {};
  stored.seen ||= {};
  stored.alerts ||= [];

  // Default alignment is provisional until checked
  // against a current map and known landmarks.
  stored.map ||= {
    minX: -2677.5,
    maxX: 2677.5,
    minZ: -2677.5,
    maxZ: 2677.5,
    verified: false,
  };

  const trackers = new Map();
  const discordActivity = new Map();

  let first = true;
  let stopped = false;
  let lastPoll = 0;
  let lastError = "";
  let running = false;

  let snapshot = {
    updatedAt: null,
    players: [],
  };

  const client = bot?.client;

  function save() {
    fs.writeFileSync(
      file + ".tmp",
      JSON.stringify(stored, null, 2)
    );

    fs.renameSync(file + ".tmp", file);
  }

  function activity(discordId) {
    discordActivity.set(discordId, Date.now());
  }

  if (client) {
    client.on(Events.MessageCreate, (message) => {
      if (
        message.guildId === config.guildId &&
        !message.author.bot
      ) {
        activity(message.author.id);
      }
    });

    client.on(Events.InteractionCreate, (interaction) => {
      if (
        interaction.guildId === config.guildId &&
        interaction.isChatInputCommand()
      ) {
        activity(interaction.user.id);
      }
    });
  }

  async function link(
    actor,
    guild,
    discordId,
    robloxId,
    remove = false
  ) {
    if (!hasAny(actor, config.authorizedRoleIds)) {
      throw new Error(
        "Only management can change Roblox links."
      );
    }

    if (!/^\d{17,20}$/.test(discordId)) {
      throw new Error(
        "Enter a valid Discord user ID."
      );
    }

    const previous = JSON.stringify(stored.links);

    if (remove) {
      delete stored.links[discordId];
    } else {
      if (!/^\d{1,16}$/.test(robloxId)) {
        throw new Error(
          "Enter the numeric Roblox user ID, not the username."
        );
      }

      const member = await guild.members.fetch({
        user: discordId,
        force: true,
      });

      if (!hasAny(member, staffRoleIds)) {
        throw new Error(
          "The Discord member must have an FSS staff role."
        );
      }

      if (
        Object.entries(stored.links).some(
          ([id, record]) =>
            id !== discordId &&
            record.robloxId === robloxId
        )
      ) {
        throw new Error(
          "That Roblox ID is already linked to another Discord member."
        );
      }

      const response = await fetch(
        "https://users.roblox.com/v1/users/" + robloxId,
        {
          signal: AbortSignal.timeout(15000),
        }
      );

      if (!response.ok) {
        throw new Error(
          "Could not verify that Roblox user ID. Check it and try again."
        );
      }

      const user = await response.json();

      if (user.isBanned) {
        throw new Error(
          "That Roblox account is banned."
        );
      }

      stored.links[discordId] = {
        robloxId,
        username: user.name,
        linkedBy: actor.id,
        linkedAt: Date.now(),
      };
    }

    try {
      save();
    } catch (error) {
      stored.links = JSON.parse(previous);
      throw error;
    }

    trackers.clear();
  }

  async function handleLink(interaction) {
    await interaction.deferReply();

    try {
      if (interaction.guildId !== config.guildId) {
        throw new Error(
          "Use this command in the FSS server."
        );
      }

      const actor = await interaction.guild.members.fetch({
        user: interaction.user.id,
        force: true,
      });

      const target = interaction.options.getUser(
        "member",
        true
      );

      const remove =
        interaction.options.getBoolean("remove") || false;

      const robloxId =
        interaction.options.getString("roblox_id") || "";

      await link(
        actor,
        interaction.guild,
        target.id,
        robloxId,
        remove
      );

      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("Staff Roblox Link Updated")
            .setDescription(
              remove
                ? "The account link was removed."
                : `Discord member <@${target.id}> is linked to Roblox ID ${robloxId}.`
            )
            .setColor(0x2ecc71),
        ],
        allowedMentions: { parse: [] },
      });
    } catch (error) {
      await interaction.editReply({
        embeds: [
          new EmbedBuilder()
            .setTitle("Account Link Failed")
            .setDescription(error.message)
            .setColor(0xe74c3c),
        ],
        allowedMentions: { parse: [] },
      });
    }
  }

  function configureMap(actor, body) {
    if (!hasAny(actor, config.authorizedRoleIds)) {
      throw new Error(
        "Only management can change map alignment."
      );
    }

    const map = {};

    for (const name of [
      "minX",
      "maxX",
      "minZ",
      "maxZ",
    ]) {
      const number = Number(body[name]);

      if (
        !Number.isFinite(number) ||
        Math.abs(number) > 100000
      ) {
        throw new Error(
          "Enter valid numeric world bounds."
        );
      }

      map[name] = number;
    }

    if (
      map.minX >= map.maxX ||
      map.minZ >= map.maxZ
    ) {
      throw new Error(
        "Minimum bounds must be below maximum bounds."
      );
    }

    map.verified = true;

    const previous = stored.map;
    stored.map = map;

    try {
      save();
    } catch (error) {
      stored.map = previous;
      throw error;
    }
  }

  async function flushAlerts() {
    if (!stored.alerts.length) return;

    const channel = await client.channels.fetch(
      ALERT_CHANNEL
    );

    if (
      !channel?.isTextBased() ||
      typeof channel.send !== "function"
    ) {
      throw new Error(
        "AFK alert channel cannot receive messages."
      );
    }

    for (const alert of [...stored.alerts].slice(0, 5)) {
      const embed = new EmbedBuilder()
        .setTitle(alert.title)
        .setDescription(alert.description)
        .setColor(
          alert.kind === "afk"
            ? 0xe74c3c
            : 0xf39c12
        )
        .setTimestamp(alert.time)
        .setFooter({
          text: "Florida State Roleplay | ER:LC Monitoring",
        });

      await channel.send({
        content: `<@&${ALERT_ROLE}>`,
        embeds: [embed],
        allowedMentions: {
          roles: [ALERT_ROLE],
          users: [],
          parse: [],
        },
      });

      stored.alerts = stored.alerts.filter(
        (entry) => entry.id !== alert.id
      );

      save();
    }
  }

  async function ingest(data, now = Date.now()) {
    if (
      !Array.isArray(data.Players) ||
      !Array.isArray(data.CommandLogs) ||
      !data.Staff ||
      !Number.isFinite(data.OwnerId) ||
      !Array.isArray(data.CoOwnerIds)
    ) {
      throw new Error(
        "Unexpected ERLC response. Required player, staff, owner, or command data is missing."
      );
    }

    const guild = await client.guilds.fetch(
      config.guildId
    );

    const linkedStaff = new Map();

    const owners = new Set([
      String(data.OwnerId),
      ...data.CoOwnerIds.map(String),
    ]);

    for (const [discordId, item] of Object.entries(
      stored.links
    )) {
      let member;

      try {
        member = await guild.members.fetch({
          user: discordId,
          force: true,
        });
      } catch (error) {
        if (error.code === 10007) continue;
        throw error;
      }

      if (hasAny(member, staffRoleIds)) {
        linkedStaff.set(item.robloxId, discordId);
      }

      if (
        member.id === guild.ownerId ||
        hasAny(member, ownerRoles)
      ) {
        owners.add(item.robloxId);
      }
    }

    const gameStaff = new Set(
      Object.values(data.Staff).flatMap(
        (group) => Object.keys(group || {})
      )
    );

    for (const player of data.Players) {
      const who = playerIdentity(player.Player);

      if (
        who &&
        /Server (Administrator|Moderator|Owner)/i.test(
          player.Permission || ""
        )
      ) {
        gameStaff.add(who.id);
      }
    }

    const isStaff = (id) =>
      gameStaff.has(id) || linkedStaff.has(id);

    const latestCommand = new Map();

    const commands = [...data.CommandLogs].sort(
      (a, b) =>
        Number(a.Timestamp) - Number(b.Timestamp)
    );

    for (const entry of commands) {
      const identity = playerIdentity(entry.Player);
      const stamp = Number(entry.Timestamp) * 1000;

      if (
        !identity ||
        !Number.isFinite(stamp) ||
        stamp > now + 60000
      ) {
        continue;
      }

      latestCommand.set(
        identity.id,
        Math.max(
          latestCommand.get(identity.id) || 0,
          stamp
        )
      );

      const key = JSON.stringify([
        entry.Timestamp,
        entry.Player,
        entry.Command,
      ]);

      if (stored.seen[key]) continue;

      stored.seen[key] = now;

      if (
        !first &&
        stamp >= lastPoll - 1000
      ) {
        latestCommand.set(identity.id, now);
      }

      // First poll establishes a baseline.
      // It does not alert on historical commands.
      if (
        !first &&
        stamp >= now - 120000 &&
        isStaff(identity.id) &&
        !owners.has(identity.id) &&
        massTarget(entry.Command)
      ) {
        stored.alerts.push({
          id: "command:" + key,
          kind: "command",
          playerId: identity.id,
          time: stamp,
          title: "Staff Mass-Target Command",
          description:
            `${identity.name} (${identity.id}) used a command targeting all or others.\n\n` +
            `Command: ${String(entry.Command).slice(0, 1000)}\n\n` +
            "Review the context before taking action.",
        });
      }
    }

    for (const [key, time] of Object.entries(stored.seen)) {
      if (time < now - 86400000) {
        delete stored.seen[key];
      }
    }

    // Unknown time during an outage is not counted as AFK.
    if (
      !lastPoll ||
      now - lastPoll > 45000
    ) {
      trackers.clear();
    }

    const online = new Set();
    const players = [];

    for (const player of data.Players) {
      const who = playerIdentity(player.Player);

      if (!who) continue;

      online.add(who.id);

      const staff =
        isStaff(who.id) ||
        /Server (Administrator|Moderator|Owner)/i.test(
          player.Permission || ""
        );

      const exempt =
        owners.has(who.id) ||
        player.Permission === "Server Owner";

      const x = player.Location?.LocationX;
      const z = player.Location?.LocationZ;

      const validLocation =
        typeof x === "number" &&
        Number.isFinite(x) &&
        typeof z === "number" &&
        Number.isFinite(z);

      let tracker = trackers.get(who.id);

      const discordId = linkedStaff.get(who.id);
      const commandAt = latestCommand.get(who.id) || 0;

      const externalAt = discordId
        ? discordActivity.get(discordId) || 0
        : 0;

      if (
        !validLocation ||
        !staff ||
        exempt
      ) {
        trackers.delete(who.id);
        tracker = null;
      } else if (!tracker) {
        tracker = {
          x,
          z,
          activeAt: now,
          alerted: false,
        };

        trackers.set(who.id, tracker);
      } else if (
        Math.hypot(
          x - tracker.x,
          z - tracker.z
        ) >= MOVEMENT ||
        commandAt > tracker.activeAt ||
        externalAt > tracker.activeAt
      ) {
        tracker.x = x;
        tracker.z = z;
        tracker.activeAt = now;
        tracker.alerted = false;
      }

      const afk = Boolean(
        tracker &&
        now - tracker.activeAt >= AFK_MS
      );

      if (afk && !tracker.alerted) {
        stored.alerts.push({
          id: `afk:${who.id}:${tracker.activeAt}`,
          kind: "afk",
          playerId: who.id,
          time: now,
          title: "Possible Staff AFK",
          description:
            `${who.name} (${who.id}) has no detected movement or recorded activity for at least 10 minutes.\n\n` +
            `Location: ${player.Location.StreetName || "Unknown street"}, postal ${player.Location.PostalCode || "unknown"}\n\n` +
            "Ordinary in-game chat is not available through this API. Check the situation before taking action.",
        });

        tracker.alerted = true;
      }

      players.push({
        id: who.id,
        name: who.name,
        team: player.Team || "Unknown",
        staff,
        exempt,
        afk,
        discordId: discordId || null,
        x: validLocation ? x : null,
        z: validLocation ? z : null,
        postal: player.Location?.PostalCode || "",
        street: player.Location?.StreetName || "",
        idleMinutes: tracker
          ? Math.floor(
              (now - tracker.activeAt) / 60000
            )
          : 0,
      });
    }

    for (const id of trackers.keys()) {
      if (!online.has(id)) {
        trackers.delete(id);
      }
    }

    // Drop unsent AFK alerts if the player resumed activity.
    stored.alerts = stored.alerts.filter(
      (alert) =>
        !owners.has(alert.playerId) &&
        (
          alert.kind !== "afk" ||
          players.some(
            (player) =>
              player.id === alert.playerId &&
              player.afk
          )
        )
    );

    first = false;
    lastPoll = now;
    lastError = "";

    snapshot = {
      updatedAt: now,
      players,
    };

    save();

    await flushAlerts().catch((error) => {
      console.error(
        "ERLC alert delivery failed:",
        error.message
      );
    });
  }

  async function poll() {
    if (
      running ||
      stopped ||
      !client?.isReady() ||
      !process.env.ERLC_API_KEY
    ) {
      return;
    }

    running = true;

    let delay = POLL_MS;

    try {
      const response = await fetch(
        "https://api.erlc.gg/v2/server?Players=true&Staff=true&CommandLogs=true",
        {
          headers: {
            "server-key": process.env.ERLC_API_KEY,
          },
          signal: AbortSignal.timeout(12000),
        }
      );

      if (response.status === 429) {
        const body = await response.json().catch(
          () => ({})
        );

        delay = Math.max(
          POLL_MS,
          (
            Number(response.headers.get("retry-after")) ||
            Number(body.retry_after) ||
            60
          ) * 1000
        );

        throw new Error(
          "ERLC rate limit reached. Polling paused until the retry period ends."
        );
      }

      if (
        [400, 401, 403, 404].includes(response.status)
      ) {
        stopped = true;

        throw new Error(
          `ERLC HTTP ${response.status}. Monitoring stopped; check the API key/settings and redeploy.`
        );
      }

      if (!response.ok) {
        throw new Error(
          `ERLC returned HTTP ${response.status}.`
        );
      }

      if (
        response.headers.get(
          "x-ratelimit-remaining"
        ) === "0"
      ) {
        const reset =
          Number(
            response.headers.get("x-ratelimit-reset")
          ) * 1000;

        if (Number.isFinite(reset)) {
          delay = Math.max(
            delay,
            reset - Date.now() + 1000
          );
        }
      }

      await ingest(await response.json());
    } catch (error) {
      lastError = error.message;
      trackers.clear();

      console.error(
        "ERLC monitoring:",
        error.message
      );
    } finally {
      running = false;

      if (!stopped) {
        setTimeout(
          () => void poll(),
          delay
        ).unref();
      }
    }
  }

  if (client && process.env.ERLC_API_KEY) {
    if (client.isReady()) {
      void poll();
    } else {
      client.once(
        Events.ClientReady,
        () => void poll()
      );
    }
  }

  return {
    activity,
    link,
    handleLink,
    configureMap,
    ingest,

    snapshot: () => ({
      ...snapshot,
      enabled: Boolean(
        client && process.env.ERLC_API_KEY
      ),
      error: lastError,
      stale:
        !snapshot.updatedAt ||
        Date.now() - snapshot.updatedAt > 45000,
      map: stored.map,
    }),

    links: () =>
      Object.entries(stored.links).map(
        ([discordId, value]) => ({
          discordId,
          ...value,
        })
      ),
  };
};

module.exports.massTarget = massTarget;
module.exports.playerIdentity = playerIdentity;