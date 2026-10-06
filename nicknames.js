const {
  Events,
  PermissionFlagsBits,
} = require("discord.js");

const config = require("./config.json");

// Lowest rank first, highest rank last.
const ranks = [
  { id: "1555802382846140446", prefix: "T" },
  { id: "1555723630225264731", prefix: "TM" },
  { id: "1555723523987742901", prefix: "JM" },
  { id: "1555723457331855462", prefix: "SM" },
  { id: "1555723385672302643", prefix: "HM" },

  { id: "1555723028552228914", prefix: "TA" },
  { id: "1555722916560113754", prefix: "JA" },
  { id: "1555722873065185370", prefix: "SA" },
  { id: "1555722797265977486", prefix: "HA" },

  { id: "1555722545804607568", prefix: "JS" },
  { id: "1556089534305804418", prefix: "S" },
  { id: "1555722489575776376", prefix: "SS" },
  { id: "1556511796150411284", prefix: "AHSV" },
  { id: "1555722441471295541", prefix: "HSV" },

  { id: "1556353609459966052", prefix: "IAJA" },
  { id: "1556353659502333982", prefix: "IAA" },
  { id: "1556354058476851305", prefix: "IASA" },
  { id: "1556511188920176771", prefix: "AHIA" },
  { id: "1556354143197860051", prefix: "HIA" },

  { id: "1556174273985384548", prefix: "CM" },
  { id: "1556174793068249198", prefix: "CD" },

  { id: "1555721640808022026", prefix: "JMG" },
  { id: "1555721604565307404", prefix: "MGR" },
  { id: "1555721548843982868", prefix: "SMG" },
  { id: "1555721493520973864", prefix: "HoM" },

  { id: "1556102313431797762", prefix: "ACoS" },
  { id: "1556063234929328219", prefix: "CoS" },

  { id: "1555720964904460318", prefix: "AD" },
  { id: "1555720906163093574", prefix: "DD" },
  { id: "1555720842560667648", prefix: "D" },

  { id: "1555721885583409194", prefix: "CO" },
  { id: "1555721825684557995", prefix: "O" },
  { id: "1555720423927455824", prefix: "CF" },
  { id: "1555720317782065273", prefix: "F" },
];

const knownPrefixes = new Set(
  ranks.map((rank) => rank.prefix.toLowerCase())
);

function removeRankPrefix(name) {
  let result = name;

  // Remove existing recognized prefixes without stacking them.
  while (true) {
    const match = result.match(/^\[([^\]]+)\]\s*/);

    if (
      !match ||
      !knownPrefixes.has(match[1].toLowerCase())
    ) {
      break;
    }

    result = result.slice(match[0].length);
  }

  return result.trim();
}

function highestRank(member) {
  for (let index = ranks.length - 1; index >= 0; index--) {
    if (member.roles.cache.has(ranks[index].id)) {
      return ranks[index];
    }
  }

  return null;
}

module.exports = function installNicknames(client) {
  const timers = new Map();
  const running = new Set();
  const pending = new Set();

  async function updateNickname(memberId) {
    if (running.has(memberId)) {
      pending.add(memberId);
      return;
    }

    running.add(memberId);

    try {
      do {
        pending.delete(memberId);

        const guild = client.guilds.cache.get(config.guildId);
        if (!guild) return;

        let member;

        try {
          member = await guild.members.fetch({
            user: memberId,
            force: true,
          });
        } catch (error) {
          if (error.code === 10007) return;
          throw error;
        }

        if (
          member.user.bot ||
          member.id === guild.ownerId
        ) {
          return;
        }

        const bot =
          guild.members.me || await guild.members.fetchMe();

        if (
          !bot.permissions.has(
            PermissionFlagsBits.ManageNicknames
          ) ||
          !member.manageable
        ) {
          return;
        }

        const rank = highestRank(member);
        const currentName =
          member.nickname ||
          member.user.globalName ||
          member.user.username;

        const baseName =
          removeRankPrefix(currentName) ||
          member.user.globalName ||
          member.user.username;

        let desiredNickname;

        if (rank) {
          const prefix = `[${rank.prefix}] `;

          // Discord nicknames have a 32-character limit.
          const availableLength = 32 - prefix.length;

          desiredNickname =
            prefix + baseName.slice(0, availableLength);
        } else {
          // Leave ordinary members' nicknames alone.
          if (
            !member.nickname ||
            removeRankPrefix(member.nickname) ===
              member.nickname.trim()
          ) {
            return;
          }

          desiredNickname = baseName.slice(0, 32);
        }

        if (member.nickname !== desiredNickname) {
          await member.setNickname(
            desiredNickname,
            "Automatic staff rank nickname update"
          );
        }
      } while (pending.has(memberId));
    } catch (error) {
      console.error(
        `Nickname update failed for ${memberId}:`,
        error.code || error.message
      );
    } finally {
      running.delete(memberId);

      if (pending.delete(memberId)) {
        schedule(memberId);
      }
    }
  }

  function schedule(memberId) {
    const previous = timers.get(memberId);

    if (previous) {
      clearTimeout(previous);
    }

    // Wait briefly for promotion role additions/removals to finish.
    timers.set(
      memberId,
      setTimeout(() => {
        timers.delete(memberId);
        void updateNickname(memberId);
      }, 2000)
    );
  }

  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    if (newMember.guild.id !== config.guildId) return;

    const rolesChanged =
      oldMember.roles.cache.size !==
        newMember.roles.cache.size ||
      oldMember.roles.cache.some(
        (role) => !newMember.roles.cache.has(role.id)
      );

    if (rolesChanged) {
      schedule(newMember.id);
    }
  });

  client.on(Events.GuildMemberAdd, (member) => {
    if (member.guild.id === config.guildId) {
      schedule(member.id);
    }
  });

  // Update existing staff when the bot starts.
  client.once(Events.ClientReady, async () => {
    try {
      const guild = client.guilds.cache.get(config.guildId);
      if (!guild) return;

      const members = await guild.members.fetch();

      for (const member of members.values()) {
        if (
          highestRank(member) ||
          (
            member.nickname &&
            removeRankPrefix(member.nickname) !==
              member.nickname.trim()
          )
        ) {
          await updateNickname(member.id);
        }
      }

      console.log("Staff nickname synchronization completed.");
    } catch (error) {
      console.error(
        "Startup nickname synchronization failed:",
        error.code || error.message
      );
    }
  });
};