"use strict";

const { Events, PermissionFlagsBits } = require("discord.js");
const config = require("./config.json");

// Lowest rank first. These are rank roles, not group roles.
const ranks = [
  ["1555802382846140446", "T"],
  ["1555723630225264731", "TM"],
  ["1555723523987742901", "JM"],
  ["1555723457331855462", "SM"],
  ["1555723385672302643", "HM"],
  ["1555723028552228914", "TA"],
  ["1555722916560113754", "JA"],
  ["1555722873065185370", "SA"],
  ["1555722797265977486", "HA"],
  ["1555722545804607568", "JS"],
  ["1556089534305804418", "S"],
  ["1555722489575776376", "SS"],
  ["1556511796150411284", "AHSV"],
  ["1555722441471295541", "HSV"],
  ["1556353609459966052", "IAJA"],
  ["1556353659502333982", "IAA"],
  ["1556354058476851305", "IASA"],
  ["1556511188920176771", "AHIA"],
  ["1556354143197860051", "HIA"],
  ["1556174273985384548", "CM"],
  ["1556174793068249198", "CD"],
  ["1555721640808022026", "JMG"],
  ["1555721604565307404", "MGR"],
  ["1555721548843982868", "SMG"],
  ["1555721493520973864", "HoM"],
  ["1556102313431797762", "ACoS"],
  ["1556063234929328219", "CoS"],
  ["1555720964904460318", "AD"],
  ["1555720906163093574", "DD"],
  ["1555720842560667648", "D"],
  ["1555721885583409194", "CO"],
  ["1555721825684557995", "O"],
  ["1555720423927455824", "CF"],
  ["1555720317782065273", "F"],
];

const codes = new Set(
  ranks.map(([, code]) => code.toLowerCase())
);

function removeRankPrefix(name) {
  let result = name;

  while (true) {
    const match = result.match(/^\[([A-Za-z]+)\]\s*/);

    if (!match || !codes.has(match[1].toLowerCase())) {
      return result;
    }

    result = result.slice(match[0].length);
  }
}

module.exports = function enableNicknames(client) {
  if (client.__fssNicknamesEnabled) return;

  client.__fssNicknamesEnabled = true;

  const timers = new Map();
  let queue = Promise.resolve();

  async function update(member) {
    if (
      member.guild.id !== config.guildId ||
      member.user.bot
    ) {
      return;
    }

    const rank = [...ranks]
      .reverse()
      .find(([id]) => member.roles.cache.has(id));

    const current =
      member.nickname ||
      member.user.globalName ||
      member.user.username;

    const base =
      removeRankPrefix(current) || member.user.username;

    // Only change nonstaff members when removing an old rank prefix.
    if (!rank && base === current) return;

    const prefix = rank ? `[${rank[1]}] ` : "";
    const nickname =
      prefix + base.slice(0, 32 - prefix.length);

    if (member.nickname === nickname) return;

    const bot =
      member.guild.members.me ||
      await member.guild.members.fetchMe();

    if (
      !bot.permissions.has(
        PermissionFlagsBits.ManageNicknames
      ) ||
      !member.manageable
    ) {
      console.log(
        `Nickname skipped for ${member.id}: ` +
        "check Manage Nicknames and role hierarchy."
      );

      return;
    }

    await member.setNickname(
      nickname,
      "Match highest configured staff rank"
    );

    console.log(
      `Staff nickname updated for ${member.id}: ${nickname}`
    );
  }

  function enqueue(member) {
    queue = queue
      .then(() => update(member))
      .catch((error) => {
        console.error(
          `Nickname update failed for ${member.id}:`,
          error
        );
      });

    return queue;
  }

  function schedule(member) {
    if (member.guild.id !== config.guildId) return;

    clearTimeout(timers.get(member.id));

    timers.set(
      member.id,
      setTimeout(() => {
        timers.delete(member.id);

        enqueue(
          member.guild.members.cache.get(member.id) ||
          member
        );
      }, 1500)
    );
  }

  client.on(Events.GuildMemberAdd, schedule);

  client.on(
    Events.GuildMemberUpdate,
    (before, after) => {
      const rolesChanged =
        before.roles.cache.size !== after.roles.cache.size ||
        before.roles.cache.some(
          (role) => !after.roles.cache.has(role.id)
        );

      if (
        rolesChanged ||
        before.nickname !== after.nickname
      ) {
        schedule(after);
      }
    }
  );

  async function syncExistingMembers() {
    console.log(
      "Automatic staff nicknames are enabled."
    );

    try {
      const guild = await client.guilds.fetch(
        config.guildId
      );

      await guild.members.fetchMe();

      const members = await guild.members.fetch();

      for (const member of members.values()) {
        await enqueue(member);
      }

      console.log(
        "Staff nickname startup sync finished."
      );
    } catch (error) {
      console.error(
        "Staff nickname startup sync failed. " +
        "Check Server Members Intent:",
        error
      );
    }
  }

  if (client.isReady()) {
    void syncExistingMembers();
  } else {
    client.once(
      Events.ClientReady,
      syncExistingMembers
    );
  }
};