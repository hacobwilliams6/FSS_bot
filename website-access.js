const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const {
  PermissionFlagsBits,
  MessageFlags,
} = require("discord.js");

const guildId = "1562109717470384261";
const file = path.join(__dirname, "data", "website-access.json");

fs.mkdirSync(path.dirname(file), { recursive: true });

let data = fs.existsSync(file)
  ? JSON.parse(fs.readFileSync(file, "utf8"))
  : {
      salt: crypto.randomBytes(32).toString("hex"),
      bans: {},
      visitors: {},
    };

if (
  !data ||
  typeof data.salt !== "string" ||
  data.salt.length < 32 ||
  !data.bans ||
  Array.isArray(data.bans) ||
  typeof data.bans !== "object" ||
  !data.visitors ||
  Array.isArray(data.visitors) ||
  typeof data.visitors !== "object"
) {
  throw new Error(
    "Invalid data/website-access.json. Restore its backup."
  );
}

function commit(next) {
  fs.writeFileSync(
    file + ".tmp",
    JSON.stringify(next, null, 2)
  );

  fs.renameSync(file + ".tmp", file);
  data = next;
}

if (!fs.existsSync(file)) commit(data);

let context;

function attach(value) {
  context = value;
}

function assertAllowed(id) {
  if (Object.hasOwn(data.bans, id)) {
    const error = new Error(
      "This Discord account is banned from the website."
    );

    error.status = 403;
    throw error;
  }
}

function visitorKey(req) {
  const ip = context.reportedLoginIp(req);

  if (!ip || ip === "Unavailable") return null;

  return crypto
    .createHmac("sha256", data.salt)
    .update(ip)
    .digest("hex");
}

function updatedVisitors(key) {
  const visitors = { ...data.visitors };
  const cutoff = Date.now() - 90 * 86400000;

  for (const [id, record] of Object.entries(visitors)) {
    if (!record || record.lastSeen < cutoff) {
      delete visitors[id];
    }
  }

  const ids = Object.keys(visitors).sort(
    (a, b) => visitors[a].lastSeen - visitors[b].lastSeen
  );

  while (ids.length >= 5000 && !visitors[key]) {
    delete visitors[ids.shift()];
  }

  return visitors;
}

function record(req, user, visit) {
  const key = visitorKey(req);
  if (!key) return null;

  const now = Date.now();
  const visitors = updatedVisitors(key);
  const previous = visitors[key];

  const entry = previous
    ? {
        ...previous,
        accounts: { ...previous.accounts },
      }
    : {
        reference: crypto.randomUUID(),
        firstSeen: now,
        lastSeen: now,
        lastLogged: 0,
        visits: 0,
        accounts: {},
      };

  entry.lastSeen = now;

  if (visit) entry.visits += 1;
  if (user) entry.accounts[user.id] = now;

  const accounts = Object.entries(entry.accounts).sort(
    (a, b) => b[1] - a[1]
  );

  entry.accounts = Object.fromEntries(accounts.slice(0, 10));

  const shouldLog =
    visit && now - entry.lastLogged >= 86400000;

  if (shouldLog) entry.lastLogged = now;

  visitors[key] = entry;
  commit({ ...data, visitors });

  return { entry, shouldLog };
}

function remember(req, user) {
  record(req, user, false);
}

function observe(req, res, pathname) {
  if (
    req.method !== "GET" ||
    !["/", "/dashboard"].includes(pathname)
  ) {
    return;
  }

  res.once("finish", () => {
    if (res.statusCode !== 200) return;

    try {
      const candidate = context.sessions.get(
        context.cookies(req).fss_session
      );

      const session =
        candidate &&
        candidate.expires > Date.now() &&
        !Object.hasOwn(data.bans, candidate.user.id)
          ? candidate
          : null;

      const result = record(req, session?.user, true);

      if (!result?.shouldLog) return;

      const { entry } = result;
      const accounts = Object.keys(entry.accounts);

      context.extraAudit(
        "Website Visit (once per IP / 24 hours)",
        session,
        req,
        [
          {
            name: "Visitor reference",
            value: entry.reference,
          },
          {
            name: "First observed",
            value:
              "<t:" +
              Math.floor(entry.firstSeen / 1000) +
              ":F>",
          },
          {
            name: "Page requests observed",
            value: entry.visits,
          },
          {
            name:
              "Previously signed-in accounts on this IP (unverified match)",
            value: accounts.length
              ? accounts.join(", ")
              : "None recorded",
          },
          {
            name: "Identity note",
            value:
              "Only a current Discord sign-in confirms the account. " +
              "Shared networks and VPNs can match different people.",
          },
        ]
      );
    } catch (error) {
      console.error(
        "Persistent visitor logging failed:",
        error.message
      );
    }
  });
}

async function handle(interaction) {
  if (
    !interaction.isChatInputCommand() ||
    !["websiteban", "websiteunban"].includes(
      interaction.commandName
    )
  ) {
    return false;
  }

  await interaction.deferReply({
    flags: MessageFlags.Ephemeral,
  });

  try {
    if (interaction.guildId !== guildId) {
      throw new Error(
        "Use these commands in the website logging server."
      );
    }

    const actor = await interaction.guild.members.fetch({
      user: interaction.user.id,
      force: true,
    });

    if (
      !actor.permissions.has(
        PermissionFlagsBits.Administrator
      )
    ) {
      throw new Error(
        "Only administrators in this server can manage website bans."
      );
    }

    if (!context) {
      throw new Error(
        "Website integration is not running. " +
        "Start node website.js with RUN_BOT=true."
      );
    }

    const id = interaction.options
      .getString("account_id", true)
      .trim();

    if (!/^\d{17,20}$/.test(id)) {
      throw new Error(
        "Enter the Discord account ID, not a username."
      );
    }

    const banning =
      interaction.commandName === "websiteban";

    const reason = interaction.options
      .getString("reason", true)
      .trim();

    if (!reason) throw new Error("Enter a reason.");

    const bans = { ...data.bans };

    if (banning) {
      bans[id] = {
        by: actor.id,
        reason,
        date: new Date().toISOString(),
      };
    } else {
      if (!Object.hasOwn(bans, id)) {
        throw new Error(
          "That account is not website-banned."
        );
      }

      delete bans[id];
    }

    commit({ ...data, bans });

    if (banning) {
      for (const [sid, session] of context.sessions) {
        if (session.user.id === id) {
          context.sessions.delete(sid);
        }
      }
    }

    context.extraAudit(
      banning
        ? "Website Account Banned"
        : "Website Account Unbanned",
      { user: { id: actor.id } },
      null,
      [
        {
          name: "Target account ID",
          value: id,
        },
        {
          name: "Reason",
          value: reason,
        },
      ]
    );

    await interaction.editReply({
      embeds: [
        {
          title: banning
            ? "Website Account Banned"
            : "Website Account Unbanned",
          description:
            "Discord account **" +
            id +
            "** " +
            (banning
              ? "cannot sign in or use dashboard APIs. " +
                "Existing sessions were invalidated."
              : "can sign in again, subject to normal staff-role checks."),
          color: banning ? 0xef4444 : 0x22c55e,
        },
      ],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error(
      "Website ban command failed:",
      error.message
    );

    await interaction.editReply({
      content: error.message,
      allowedMentions: { parse: [] },
    });
  }

  return true;
}

module.exports = {
  attach,
  assertAllowed,
  remember,
  observe,
  handle,
};