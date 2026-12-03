"use strict";

require("dotenv").config();

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");
const { PermissionFlagsBits } = require("discord.js");

const config = require("./config.json");
const { hasAny } = require("./policy");
const ticketSystem = require("./tickets");

const bot =
  process.env.RUN_BOT === "true"
    ? require("./index")
    : null;

const origin = new URL(
  process.env.PUBLIC_URL || "http://localhost:3000"
).origin;

const secure = origin.startsWith("https:");
const callback = origin + "/auth/discord/callback";

// FSS website login logs v1
// FSS login IP logging
function reportedLoginIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const candidate = typeof forwarded === "string"
    ? forwarded.split(",")[0].trim()
    : req.socket.remoteAddress;

  return require("node:net").isIP(candidate || "")
    ? candidate
    : "Unavailable";
}

async function logWebsiteSession(action, user, startedAt, clientIp, device) {
  try {
    if (!bot?.client?.isReady()) {
      throw new Error("The Discord bot is not ready.");
    }

    const channel = await bot.client.channels.fetch(
      "1562109718065971293"
    );

    if (
      channel?.id !== "1562109718065971293" ||
      typeof channel.send !== "function"
    ) {
      throw new Error(
        "The website login log channel is unavailable."
      );
    }

    const now = Date.now();

    const fields = [
      {
        name: "Account",
        value: "<@" + user.id + ">",
      },
      {
        name: "Username",
        value: String(user.username || "Unknown").slice(0, 100),
      },
      {
        name: "Discord ID",
        value: user.id,
      },
      {
        name: "Time",
        value: "<t:" + Math.floor(now / 1000) + ":F>",
      },
    ];

    fields.push({
      name: "Reported client IP",
      value: clientIp || "Unavailable",
    });

    fields.push({
      name: "Reported browser / OS",
      value: device || "Unknown",
    });

    if (action === "logout" && Number.isFinite(startedAt)) {
      const seconds = Math.max(
        0,
        Math.floor((now - startedAt) / 1000)
      );

      fields.push({
        name: "Session duration",
        value:
          Math.floor(seconds / 3600) + "h " +
          Math.floor(seconds / 60) % 60 + "m " +
          seconds % 60 + "s",
      });
    }

    await channel.send({
      embeds: [
        {
          title:
            action === "login"
              ? "Website Sign-In"
              : "Website Sign-Out",
          description:
            action === "login"
              ? "A user successfully signed in through Discord. Dashboard access still depends on their server roles."
              : "A user signed out of the website.",
          color: action === "login" ? 0x22c55e : 0x64748b,
          fields,
          footer: {
            text: "Florida State Roleplay | Website Sessions",
          },
          timestamp: new Date(now).toISOString(),
        },
      ],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error(
      "Website session log failed:",
      error.message
    );
  }
}


// FSS dashboard audit v1
function websiteDevice(req) {
  const ua = String(req.headers["user-agent"] || "").slice(0, 1000);

  const browser =
    /Edg\//i.test(ua) ? "Microsoft Edge" :
    /OPR\//i.test(ua) ? "Opera" :
    /Firefox\//i.test(ua) ? "Firefox" :
    /Chrome\//i.test(ua) ? "Chrome" :
    /Safari\//i.test(ua) ? "Safari" :
    "Unknown browser";

  const os =
    /Android/i.test(ua) ? "Android" :
    /iPhone|iPad|iPod/i.test(ua) ? "iOS / iPadOS" :
    /Windows/i.test(ua) ? "Windows" :
    /Macintosh|Mac OS X/i.test(ua) ? "macOS" :
    /Linux/i.test(ua) ? "Linux" :
    "Unknown operating system";

  return browser + " on " + os;
}

async function logDashboardAction(member, body, result, failed) {
  try {
    if (!bot?.client?.isReady()) {
      throw new Error("The Discord bot is not ready.");
    }

    const channel = await bot.client.channels.fetch(
      "1562109718065971293"
    );

    if (
      channel?.id !== "1562109718065971293" ||
      typeof channel.send !== "function"
    ) {
      throw new Error("The audit channel is unavailable.");
    }

    const fields = [
      {
        name: "Performed by",
        value: "<@" + member.id + "> (" + member.id + ")",
      },
      {
        name: "Command",
        value: String(body.command || "Unknown").slice(0, 100),
      },
      {
        name: "Result",
        value: String(result || "No result provided").slice(0, 1000),
      },
    ];

    if (body.command === "ticket") {
      fields.push({
        name: "Ticket action",
        value: String(body.action || "Unknown").slice(0, 100),
      });
    }

    const identifiers = [
      ["member", "Target member ID"],
      ["rank", "Rank ID"],
      ["role", "Role ID"],
      ["channelId", "Ticket channel ID"],
      ["category", "Destination category ID"],
    ];

    for (const [key, label] of identifiers) {
      const value = String(body[key] || "");
      if (/^\d{17,20}$/.test(value)) {
        fields.push({ name: label, value });
      }
    }

    await channel.send({
      embeds: [{
        title: "Website Dashboard Action",
        color: failed ? 0xef4444 : 0x3498db,
        fields,
        timestamp: new Date().toISOString(),
        footer: {
          text: "Florida State Roleplay | Website Audit",
        },
      }],
      allowedMentions: { parse: [] },
    });
  } catch (error) {
    console.error("Dashboard audit log failed:", error.message);
  }
}


// FSS extra audit v1
const auditQueue = [];
const auditCooldowns = new Map();
let auditSending = false;

async function flushExtraAudit() {
  if (
    auditSending ||
    !auditQueue.length ||
    !bot?.client?.isReady()
  ) return;

  auditSending = true;

  try {
    const channel = await bot.client.channels.fetch(
      "1562109718065971293"
    );

    if (!channel || typeof channel.send !== "function") {
      throw new Error("Extra audit channel unavailable.");
    }

    let sent = 0;

    while (auditQueue.length && sent++ < 5) {
      await channel.send({
        embeds: [auditQueue[0]],
        allowedMentions: { parse: [] },
      });

      auditQueue.shift();
    }
  } catch (error) {
    console.error("Extra website audit failed:", error.message);
  } finally {
    auditSending = false;
  }
}

setInterval(() => {
  for (const [key, until] of auditCooldowns) {
    if (until <= Date.now()) auditCooldowns.delete(key);
  }

  void flushExtraAudit();
}, 5000).unref();

function extraAudit(title, session, req, details = []) {
  const fields = [
    {
      name: "Account",
      value: session?.user
        ? "<@" + session.user.id + "> (" + session.user.id + ")"
        : "Not authenticated",
    },
    {
      name: "Audit reference",
      value: session?.auditId || "No active session",
    },
    {
      name: "Reported IP",
      value: req
        ? reportedLoginIp(req)
        : session?.auditIp || "Unavailable",
    },
    {
      name: "Reported browser / OS",
      value: req
        ? websiteDevice(req)
        : session?.auditDevice || "Unknown",
    },
    {
      name: "Login cookie present",
      value: req
        ? (Object.hasOwn(cookies(req), "fss_session") ? "Yes" : "No")
        : "Not observed (automatic event)",
    },
    ...details,
  ];

  if (session?.startedAt) {
    fields.push({
      name: "Session started",
      value: "<t:" + Math.floor(session.startedAt / 1000) + ":F>",
    });
  }

  if (session?.expires) {
    fields.push({
      name: "Scheduled expiration",
      value: "<t:" + Math.floor(session.expires / 1000) + ":F>",
    });
  }

  if (auditQueue.length >= 200) {
    console.error("Extra audit queue full; event dropped:", title);
    return;
  }

  auditQueue.push({
    title,
    color: 0x3498db,
    fields: fields.map(field => ({
      name: field.name,
      value: String(field.value).slice(0, 1000),
    })),
    timestamp: new Date().toISOString(),
    footer: {
      text: "Florida State Roleplay | Website Audit",
    },
  });

  void flushExtraAudit();
}

function observeWebsiteAudit(req, res, pathname) {
  const initialSession = sessions.get(cookies(req).fss_session);

  res.once("finish", () => {
    const session = initialSession;

    const page = false; // Persistent visitor logger handles page visits.

    const denied =
      [401, 403].includes(res.statusCode) &&
      pathname.startsWith("/api/");

    const action =
      req.method === "POST" &&
      [
        "/api/action",
        "/api/erlc/link",
        "/api/erlc/map",
        "/api/logout",
      ].includes(pathname);

    if (!page && !denied && !action) return;

    // Never log URL queries, OAuth codes, or evidence URLs.
    const knownRoutes = [
      "/",
      "/dashboard",
      "/api/action",
      "/api/erlc/link",
      "/api/erlc/map",
      "/api/logout",
      "/api/me",
      "/api/member",
      "/api/tickets",
      "/api/messages",
      "/api/erlc",
    ];

    const route = knownRoutes.includes(pathname)
      ? pathname
      : "/api/(other)";

    const key =
      (session?.auditId || reportedLoginIp(req)) +
      ":" + route + ":" + res.statusCode;

    // Suppress repeated polling failures and rapid refreshes.
    if (!action) {
      if ((auditCooldowns.get(key) || 0) > Date.now()) return;
      if (auditCooldowns.size >= 2000) return;

      auditCooldowns.set(
        key,
        Date.now() + (denied ? 60000 : 5000)
      );
    }

    extraAudit(
      denied
        ? "Website Access Denied"
        : page
          ? "Website Page Visit"
          : "Website Dashboard Request",
      session,
      req,
      [
        {
          name: "Route",
          value: req.method + " " + route,
        },
        {
          name: "HTTP status",
          value: res.statusCode,
        },
      ]
    );
  });
}

// FSS persistent website access v1
const websiteAccess = require("./website-access");
const sessions = new Map();
websiteAccess.attach({
  sessions,
  extraAudit,
  cookies,
  reportedLoginIp,
});
const states = new Map();
const evidence = new Map();
const limits = new Map();

const random = () =>
  crypto.randomBytes(32).toString("hex");

const departments = [
  {
    id: "1556240000708780132",
    name: "General Support",
    staff: ["1556149339577909359"],
  },
  {
    id: "1557450469033508874",
    name: "Department Issues",
    staff: ["1556149339577909359"],
  },
  {
    id: "1556387598010949742",
    name: "Administrative",
    staff: ["1556149339577909359"],
  },
  {
    id: "1556388052065058927",
    name: "Staff Reports",
    staff: [
      "1556353609459966052",
      "1556353659502333982",
      "1556354058476851305",
      "1556511188920176771",
      "1556354143197860051",
    ],
  },
];

const staffIds = [
  ...new Set([
    ...config.rankRoleIds,
    ...config.authorizedRoleIds,
    ...departments.flatMap((d) => d.staff),
  ]),
];

setInterval(() => {
  const now = Date.now();

  for (const map of [sessions, states, evidence, limits]) {
    for (const [key, value] of map) {
      if (value.expires <= now) {
        if (map === sessions) {
          extraAudit("Website Session Expired", value, null);
        }
        map.delete(key);
      }
    }
  }
}, 30000).unref();

function cookie(name, value, seconds) {
  return (
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; ` +
    `Max-Age=${seconds}` +
    (secure ? "; Secure" : "")
  );
}

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((item) => item.trim().split("="))
      .filter((item) => item.length === 2)
  );
}

function json(res, data, status = 200) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });

  res.end(JSON.stringify(data));
}

function fail(message, status = 400) {
  const error = new Error(message);
  error.status = status;
  throw error;
}

function throttle(key, maximum) {
  let item = limits.get(key);

  if (!item || item.expires <= Date.now()) {
    item = {
      count: 0,
      expires: Date.now() + 60000,
    };

    limits.set(key, item);
  }

  if (++item.count > maximum) {
    fail("Too many requests. Try again in a minute.", 429);
  }
}

async function readBody(req) {
  let bytes = 0;
  const chunks = [];

  for await (const chunk of req) {
    bytes += chunk.length;

    if (bytes > 12 * 1024 * 1024) {
      fail("Request too large. Use proof under 8 MB.", 413);
    }

    chunks.push(chunk);
  }

  try {
    return JSON.parse(
      Buffer.concat(chunks).toString("utf8")
    );
  } catch {
    fail("Invalid JSON request.");
  }
}

function text(value, maximum = 1000, required = false) {
  if (value == null && !required) return null;

  if (
    typeof value !== "string" ||
    value.length > maximum ||
    (required && !value.trim())
  ) {
    fail("Missing or invalid text field.");
  }

  return value;
}

function id(value) {
  if (
    typeof value !== "string" ||
    !/^\d{17,20}$/.test(value)
  ) {
    fail("Enter a valid Discord ID.");
  }

  return value;
}

function currentSession(req) {
  const session = sessions.get(
    cookies(req).fss_session
  );

  if (!session || session.expires <= Date.now()) {
    fail("Sign in with Discord again.", 401);
  }

  websiteAccess.assertAllowed(session.user.id);
  return session;
}

async function staff(req) {
  const session = currentSession(req);

  if (!bot?.client?.isReady()) {
    fail(
      "The bot connection is not enabled or ready yet.",
      503
    );
  }

  const guild = await bot.client.guilds.fetch(
    config.guildId
  );

  const member = await guild.members.fetch({
    user: session.user.id,
    force: true,
  });

  if (!hasAny(member, staffIds)) {
    fail(
      "Your current server roles do not grant staff access.",
      403
    );
  }

  return { session, guild, member };
}

async function discord(url, options) {
  const response = await fetch(url, {
    ...options,
    signal: AbortSignal.timeout(15000),
  });

  if (!response.ok) {
    fail(
      "Discord login could not be completed. Try signing in again.",
      502
    );
  }

  return response.json();
}

function ticketRecords() {
  const file = path.join(
    __dirname,
    "data",
    "tickets.json"
  );

  return fs.existsSync(file)
    ? JSON.parse(fs.readFileSync(file, "utf8"))
    : {};
}

async function visibleTicket(
  guild,
  member,
  channelId,
  records = ticketRecords()
) {
  const ticket = records[channelId];

  if (!ticket) fail("Ticket not found.", 404);

  const channel = await guild.channels.fetch(channelId);

  if (!channel?.isTextBased()) {
    fail("Ticket channel not found.", 404);
  }

  const department = departments.find(
    (item) => item.id === channel.parentId
  );

  const roles =
    department?.staff ||
    ticket.staffRoleIds ||
    departments[0].staff;

  if (
    (
      !hasAny(member, config.authorizedRoleIds) &&
      !hasAny(member, roles)
    ) ||
    !channel.permissionsFor(member)?.has(
      PermissionFlagsBits.ViewChannel
    )
  ) {
    fail("You do not have access to this ticket.", 403);
  }

  return { ticket, channel };
}

async function perform(guild, member, body) {
  erlc.activity(member.id);
  const name = body.command;

  const names = [
    "infraction",
    "revokeinfraction",
    "promote",
    "giverole",
    "ticket",
  ];

  if (!names.includes(name)) {
    fail("Unsupported command.");
  }

  const values = {};
  let channel = null;
  let proofToken;

  if (name === "ticket") {
    const actions = [
      "claim",
      "release",
      "rename",
      "move",
      "greet",
      "higherup",
      "add",
      "remove",
      "closerequest",
      "transcript",
      "close",
    ];

    if (!actions.includes(body.action)) {
      fail("Unsupported ticket action.");
    }

    ({ channel } = await visibleTicket(
      guild,
      member,
      id(body.channelId)
    ));

    if (body.action === "move") {
      values.category = await guild.channels.fetch(
        id(body.category)
      );
    }

    if (["add", "remove"].includes(body.action)) {
      values.member = await bot.client.users.fetch(
        id(body.member)
      );
    }

    values.name = text(
      body.name,
      80,
      body.action === "rename"
    );

    values.message = text(body.message, 1000);

    values.reason = text(
      body.reason,
      1000,
      body.action === "higherup"
    );
  } else {
    const allowed = [
      "infraction",
      "revokeinfraction",
    ].includes(name)
      ? config.infractionRoleIds
      : config.authorizedRoleIds;

    if (!hasAny(member, allowed)) {
      fail(
        "Your current roles do not allow this action.",
        403
      );
    }

    values.reason = text(body.reason, 1000, true);

    if (name === "revokeinfraction") {
      values.record_id = text(
        body.record_id,
        100,
        true
      );
    } else {
      values.member = await bot.client.users.fetch(
        id(body.member)
      );
    }

    if (name === "promote") {
      values.rank = await guild.roles.fetch(
        id(body.rank)
      );
    }

    if (name === "giverole") {
      values.role = await guild.roles.fetch(
        id(body.role)
      );
    }

    if (name === "infraction") {
      const types = [
        "Warning",
        "Strike",
        "Suspension",
        "Other",
        "Rank Blacklist",
        "Rank Lock",
      ];

      if (!types.includes(body.type)) {
        fail("Invalid infraction type.");
      }

      values.type = body.type;

      if (body.rank) {
        values.rank = await guild.roles.fetch(
          id(body.rank)
        );
      }

      const supportedTypes = [
        "image/png",
        "image/jpeg",
        "image/webp",
        "image/gif",
        "video/mp4",
        "video/webm",
        "video/quicktime",
      ];

      if (
        !body.proof ||
        !supportedTypes.includes(body.proof.type)
      ) {
        fail("Upload a supported screenshot or clip.");
      }

      const encoded = text(
        body.proof.base64,
        11200000,
        true
      );

      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) {
        fail("Invalid proof file.");
      }

      const bytes = Buffer.from(encoded, "base64");

      if (
        !bytes.length ||
        bytes.length > 8 * 1024 * 1024
      ) {
        fail("Proof must be under 8 MB.");
      }

      if (evidence.size >= 20) {
        fail(
          "Proof uploads are busy. Try again shortly.",
          503
        );
      }

      proofToken = random();

      evidence.set(proofToken, {
        bytes,
        type: body.proof.type,
        expires: Date.now() + 120000,
      });

      const extensions = {
        "image/png": ".png",
        "image/jpeg": ".jpg",
        "image/webp": ".webp",
        "image/gif": ".gif",
        "video/mp4": ".mp4",
        "video/webm": ".webm",
        "video/quicktime": ".mov",
      };

      values.proof = {
        url: origin + "/evidence/" + proofToken,
        contentType: body.proof.type,
        size: bytes.length,
        name:
          "evidence" + extensions[body.proof.type],
      };
    }
  }

  let result = { content: "Action completed." };

  const get = (key, required) => {
    const value = values[key] ?? null;

    if (required && value === null) {
      throw new Error(`Missing option: ${key}`);
    }

    return value;
  };

  // Reuses the existing bot handlers and their permission checks.
  const interaction = {
    commandName: name,
    guild,
    guildId: guild.id,
    user: member.user,
    channel,
    channelId: channel?.id,
    deferred: false,
    replied: false,
    attachmentSizeLimit: 8 * 1024 * 1024,

    isChatInputCommand: () => true,
    isButton: () => false,
    isModalSubmit: () => false,
    isRepliable: () => true,

    options: {
      getSubcommand: () => body.action,
      getString: get,
      getRole: get,
      getUser: get,
      getChannel: get,
      getAttachment: get,
      getInteger: get,
    },

    deferReply: async () => {
      interaction.deferred = true;
    },

    editReply: async (payload) => {
      result = payload;
      interaction.replied = true;
    },

    reply: async (payload) => {
      result = payload;
      interaction.replied = true;
    },
  };

  try {
    if (name === "ticket") {
      await ticketSystem.handle(interaction);
    } else {
      await bot.handleStaffCommand(interaction);
    }

    return {
      content: result.content || "",
      embeds: (result.embeds || []).map((embed) =>
        embed.toJSON ? embed.toJSON() : embed
      ),
    };
  } finally {
    if (proofToken) evidence.delete(proofToken);
  }
}

const erlc = require("./erlc")(bot, staffIds);
if (bot?.client) bot.client.fssERLC = erlc;

const page = fs.readFileSync(
  path.join(__dirname, "site.html"),
  "utf8"
);

// FSRP Staff OS integration v1
function fsrpStaffOSPage(pathname, fallback) {
  return pathname === "/dashboard" ? fs.readFileSync(path.join(__dirname, "staff-os.html"), "utf8") : fallback;
}

// FSRP Staff OS download v2
function fsrpOSDownload(req, res, pathname) {
  if (req.method !== "GET" || !["/staff-os", "/staff-os/", "/staff-os/download"].includes(pathname)) return false;
  if (pathname === "/staff-os/download") {
    res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": "attachment; filename=FSRP-Staff-OS.zip", "Cache-Control": "no-store" });
    res.end(fs.readFileSync(path.join(__dirname, "FSRP-Staff-OS.zip")));
  } else {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'" });
    res.end(fs.readFileSync(path.join(__dirname, "staff-os-download.html")));
  }
  return true;
}

// FSRP dashboard launcher download v1
const serveFSRPLauncher = require("./os-launcher-download");

const server = http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");

  try {
    const url = new URL(req.url, origin);
    observeWebsiteAudit(req, res, url.pathname);
    websiteAccess.observe(req, res, url.pathname);
    if (
      req.method === "GET" &&
      url.pathname === "/erlc-ui.js"
    ) {
      res.writeHead(200, {
        "Content-Type": "application/javascript; charset=utf-8",
        "Cache-Control": "no-store"
      });

      return fs.createReadStream(
        path.join(__dirname, "erlc-ui.js")
      ).pipe(res);
    }


    throttle(req.socket.remoteAddress, 180);
    if (serveFSRPLauncher(req, res, url.pathname, origin)) return;
    if (fsrpOSDownload(req, res, url.pathname)) return;

    if (
      req.method === "GET" &&
      url.pathname === "/health"
    ) {
      return json(res, {
        website: "online",
        bot: Boolean(bot?.client?.isReady()),
      });
    }

    if (

      req.method === "GET" &&

      ["/terms", "/terms/", "/privacy", "/privacy/"].includes(url.pathname)

    ) {

      const policyFile = url.pathname.startsWith("/terms")

        ? "terms.html"

        : "privacy.html";

      const policyPath = path.join(__dirname, policyFile);

      if (!fs.existsSync(policyPath)) {

        return json(res, { error: "Policy page not found." }, 404);

      }

      res.writeHead(200, {

        "Content-Type": "text/html; charset=utf-8",

        "Cache-Control": "no-store",

        "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

      });

      return res.end(fs.readFileSync(policyPath, "utf8"));

    }

    if (
      req.method === "GET" &&
      ["/", "/dashboard"].includes(url.pathname)
    ) {
      const nonce = random();

      res.setHeader(
        "Content-Security-Policy",
        `default-src 'self'; ` +
        `script-src 'nonce-${nonce}'; ` +
        `style-src 'unsafe-inline'; ` +
        `img-src 'self' https://cdn.discordapp.com https://media.discordapp.net; ` +
        `connect-src 'self'; frame-ancestors 'none'; ` +
        `base-uri 'none'; form-action 'self'`
      );

      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });

      return res.end(
        fsrpStaffOSPage(url.pathname, page).replaceAll("NONCE_VALUE", nonce)
      );
    }

    if (
      req.method === "GET" &&
      url.pathname === "/logo.png"
    ) {
      const file = path.join(__dirname, "logo.png");

      if (!fs.existsSync(file)) {
        res.writeHead(404);
        return res.end();
      }

      res.writeHead(200, {
        "Content-Type": "image/png",
      });

      return fs.createReadStream(file).pipe(res);
    }

    if (
      req.method === "GET" &&
      url.pathname.startsWith("/evidence/")
    ) {
      const item = evidence.get(
        url.pathname.slice(10)
      );

      if (!item || item.expires <= Date.now()) {
        fail("Evidence link expired.", 404);
      }

      res.writeHead(200, {
        "Content-Type": item.type,
        "Cache-Control": "no-store",
        "Content-Disposition": "attachment",
      });

      return res.end(item.bytes);
    }

    if (
      req.method === "GET" &&
      url.pathname === "/auth/discord"
    ) {
      if (
        !process.env.DISCORD_CLIENT_ID ||
        !process.env.DISCORD_CLIENT_SECRET
      ) {
        fail(
          "Discord login has not been configured.",
          503
        );
      }

      throttle(
        "login:" + req.socket.remoteAddress,
        10
      );

      if (states.size >= 1000) {
        fail(
          "Sign-ins are busy. Try again later.",
          503
        );
      }

      const state = random();
      const binding = random();

      states.set(state, {
        binding,
        expires: Date.now() + 300000,
      });

      const query = new URLSearchParams({
        client_id: process.env.DISCORD_CLIENT_ID,
        redirect_uri: callback,
        response_type: "code",
        scope: "identify",
        state,
      });

      res.writeHead(302, {
        Location:
          "https://discord.com/oauth2/authorize?" +
          query,
        "Set-Cookie": cookie(
          "fss_oauth",
          binding,
          300
        ),
      });

      return res.end();
    }

    if (
      req.method === "GET" &&
      url.pathname === "/auth/discord/callback"
    ) {
      const state = url.searchParams.get("state");
      const item = states.get(state);

      states.delete(state);

      if (
        !item ||
        item.expires <= Date.now() ||
        cookies(req).fss_oauth !== item.binding ||
        !url.searchParams.get("code")
      ) {
        fail(
          "Login expired or cancelled. Start again.",
          401
        );
      }

      const token = await discord(
        "https://discord.com/api/v10/oauth2/token",
        {
          method: "POST",
          headers: {
            "Content-Type":
              "application/x-www-form-urlencoded",
          },
          body: new URLSearchParams({
            client_id:
              process.env.DISCORD_CLIENT_ID,
            client_secret:
              process.env.DISCORD_CLIENT_SECRET,
            grant_type: "authorization_code",
            code: url.searchParams.get("code"),
            redirect_uri: callback,
          }),
        }
      );

      const user = await discord(
        "https://discord.com/api/v10/users/@me",
        {
          headers: {
            Authorization:
              "Bearer " + token.access_token,
          },
        }
      );

      if (!bot?.client?.isReady()) {
        fail("The staff sign-in service is unavailable.", 503);
      }

      const staffGuild = await bot.client.guilds.fetch(config.guildId);
      const staffMember = await staffGuild.members.fetch({
        user: user.id,
        force: true,
      });

      if (!hasAny(staffMember, staffIds)) {
        fail("Access denied. Your FSRP server roles do not grant staff access.", 403);
      }
      websiteAccess.assertAllowed(user.id);
      websiteAccess.remember(req, user);

      if (sessions.size >= 2000) {
        fail(
          "Sign-ins are busy. Try again later.",
          503
        );
      }

      const sid = random();

      sessions.delete(cookies(req).fss_session);

      sessions.set(sid, {
        user: {
          id: user.id,
          username: user.username,
        },
        csrf: random(),
        startedAt: Date.now(),
        auditId: crypto.randomUUID(),
        auditIp: reportedLoginIp(req),
        auditDevice: websiteDevice(req),
        expires: Date.now() + 8 * 3600000,
      });

      extraAudit("Website Session Created", sessions.get(sid), req);
      void logWebsiteSession("login", user, undefined, reportedLoginIp(req), websiteDevice(req));

      res.writeHead(302, {
        Location: "/dashboard",
        "Set-Cookie": [
          cookie("fss_session", sid, 28800),
          cookie("fss_oauth", "", 0),
        ],
      });

      return res.end();
    }

    if (url.pathname.startsWith("/api/")) {
      if (req.method === "POST") {
        const session = currentSession(req);

        if (
          req.headers.origin !== origin ||
          req.headers["x-csrf-token"] !==
            session.csrf
        ) {
          fail(
            "Request verification failed. Refresh the dashboard.",
            403
          );
        }

        throttle(
          "action:" + session.user.id,
          20
        );

        if (url.pathname === "/api/logout") {
          void logWebsiteSession("logout", session.user, session.startedAt, reportedLoginIp(req), websiteDevice(req));
          sessions.delete(
            cookies(req).fss_session
          );

          res.setHeader(
            "Set-Cookie",
            cookie("fss_session", "", 0)
          );

          return json(res, { ok: true });
        }
      }

      const { session, guild, member } =
        await staff(req);
      if (
        req.method === "GET" &&
        url.pathname === "/api/erlc"
      ) {
        return json(res, erlc.snapshot());
      }

      if (
        req.method === "GET" &&
        url.pathname === "/api/erlc/links"
      ) {
        if (!hasAny(member, config.authorizedRoleIds)) {
          fail("Only management can view staff links.", 403);
        }

        return json(res, erlc.links());
      }

      if (
        req.method === "GET" &&
        url.pathname === "/api/erlc/map-image"
      ) {
        const image = path.join(
          __dirname,
          "erlc-map.png"
        );

        if (!fs.existsSync(image)) {
          fail("Save erlc-map.png in the bot folder first.", 404);
        }

        res.writeHead(200, {
          "Content-Type": "image/png",
          "Cache-Control": "private, no-store"
        });

        return fs.createReadStream(image).pipe(res);
      }

      if (
        req.method === "POST" &&
        url.pathname === "/api/erlc/link"
      ) {
        if (!hasAny(member, config.authorizedRoleIds)) {
          fail("Only management can change staff links.", 403);
        }

        const body = await readBody(req);

        await erlc.link(
          member,
          guild,
          body.discordId,
          body.robloxId || "",
          body.remove === true
        );

        return json(res, { ok: true });
      }

      if (
        req.method === "POST" &&
        url.pathname === "/api/erlc/map"
      ) {
        if (!hasAny(member, config.authorizedRoleIds)) {
          fail("Only management can change map alignment.", 403);
        }

        erlc.configureMap(
          member,
          await readBody(req)
        );

        return json(res, { ok: true });
      }


      if (
        req.method === "GET" &&
        url.pathname === "/api/me"
      ) {
        await guild.roles.fetch();

        return json(res, {
          user: session.user,
          csrf: session.csrf,

          canManage: hasAny(
            member,
            config.authorizedRoleIds
          ),

          canInfraction: hasAny(
            member,
            config.infractionRoleIds
          ),

          ranks: config.rankRoleIds
            .map((roleId) =>
              guild.roles.cache.get(roleId)
            )
            .filter(Boolean)
            .map((role) => ({
              id: role.id,
              name: role.name,
            })),

          departments,
        });
      }

      if (
        req.method === "GET" &&
        url.pathname === "/api/member"
      ) {
        const target = await guild.members.fetch({
          user: id(url.searchParams.get("id")),
          force: true,
        });

        return json(res, {
          id: target.id,
          name: target.displayName,

          ranks: config.rankRoleIds
            .filter((roleId) =>
              target.roles.cache.has(roleId)
            )
            .map((roleId) =>
              target.roles.cache.get(roleId).name
            ),

          infractions: hasAny(
            member,
            config.infractionRoleIds
          )
            ? bot
                .getInfractions()
                .filter(
                  (record) =>
                    record.memberId === target.id
                )
            : [],
        });
      }

      if (
        req.method === "GET" &&
        url.pathname === "/api/tickets"
      ) {
        const records = ticketRecords();
        const result = [];

        for (const channelId of Object.keys(records)) {
          try {
            const { ticket, channel } =
              await visibleTicket(
                guild,
                member,
                channelId,
                records
              );

            result.push({
              channelId,
              name: channel.name,
              ownerId: ticket.ownerId,
              claimedBy: ticket.claimedBy,
              problem: ticket.problem || "",
              type: ticket.type || "general",
            });
          } catch (error) {
            if (
              ![403, 404].includes(error.status) &&
              error.code !== 10003
            ) {
              throw error;
            }
          }
        }

        return json(res, result);
      }

      if (
        req.method === "GET" &&
        url.pathname === "/api/messages"
      ) {
        const { channel } = await visibleTicket(
          guild,
          member,
          id(url.searchParams.get("channel"))
        );

        if (
          !channel.permissionsFor(member)?.has(
            PermissionFlagsBits.ReadMessageHistory
          )
        ) {
          fail(
            "You cannot read this channel's history.",
            403
          );
        }

        const messages =
          await channel.messages.fetch({
            limit: 30,
          });

        return json(
          res,
          [...messages.values()]
            .reverse()
            .map((message) => ({
              author: message.author.username,
              content: message.content,

              embeds: message.embeds.map(
                (embed) => embed.toJSON()
              ),

              attachments: [
                ...message.attachments.values(),
              ].map((attachment) => ({
                name: attachment.name,
                url: attachment.url,
              })),
            }))
        );
      }

      if (
        req.method === "POST" &&
        url.pathname === "/api/action"
      ) {
        const body = await readBody(req);
        let result;

        try {
          result = await perform(guild, member, body);
        } catch (error) {
          void logDashboardAction(
            member,
            body,
            "Failed: " + (error.status
              ? error.message
              : "Unexpected error; check Render logs."),
            true
          );
          throw error;
        }

        // Bot handlers can return failure embeds without throwing.
        // Log their actual result title instead of assuming success.
        const titles = (result.embeds || [])
          .map(embed => embed.title)
          .filter(Boolean)
          .join(" | ");

        const outcome = titles || result.content || "Action completed.";
        const failed = /failed|error|denied|not allowed/i.test(outcome);

        void logDashboardAction(member, body, outcome, failed);

        return json(res, result);
      }

      fail("Route not found.", 404);
    }

    fail("Page not found.", 404);
  } catch (error) {
    console.error(
      "Website request failed:",
      error.message
    );

    if (!res.headersSent) {
      json(
        res,
        {
          error: error.status
            ? error.message
            : "The request failed. Check the website logs.",
        },
        error.status || 500
      );
    } else {
      res.end();
    }
  }
});

server.requestTimeout = 30000;

server.listen(
  Number(process.env.PORT || 3000),
  "0.0.0.0",
  () => {
    console.log(
      "FSS website listening on port " +
      (process.env.PORT || 3000)
    );
  }
);