(() => {
  "use strict";

  if (location.pathname !== "/dashboard") return;

  const tools = document.getElementById("tools");
  const tabs = tools?.querySelector(".tabs");

  if (!tabs) return;

  const style = document.createElement("style");

  style.textContent = `
    .erlc-layout {
      display:grid;
      grid-template-columns:minmax(0,2fr) minmax(260px,1fr);
      gap:20px;
      margin-top:20px;
    }

    .erlc-map {
      position:relative;
      aspect-ratio:1;
      overflow:hidden;
      background:#18202b;
      border:1px solid #334663;
      border-radius:12px;
    }

    .erlc-map img {
      width:100%;
      height:100%;
      display:block;
      object-fit:fill;
    }

    .erlc-dot {
      position:absolute;
      transform:translate(-50%,-50%);
      width:12px;
      height:12px;
      border:2px solid white;
      border-radius:50%;
      padding:0;
      background:#4c98ff;
      z-index:2;
    }

    .erlc-dot:hover {
      transform:translate(-50%,-50%) scale(1.4);
    }

    .erlc-dot.staff { background:#58d8aa; }

    .erlc-dot.afk {
      background:#ff3535;
      box-shadow:0 0 10px #ff3535;
    }

    .erlc-dot.owner { background:#c693ff; }

    .erlc-dot.stale {
      background:#86919f;
      box-shadow:none;
    }

    .erlc-roster {
      max-height:650px;
      overflow:auto;
    }

    .erlc-person {
      display:block;
      width:100%;
      margin:8px 0;
      text-align:left;
      justify-content:flex-start;
      font-size:12px;
    }

    .erlc-note {
      position:absolute;
      inset:20px;
      display:grid;
      place-items:center;
      text-align:center;
      background:#152031;
      z-index:1;
      color:#bccbe0;
      padding:20px;
    }

    .erlc-settings { margin-top:20px; }

    .erlc-bounds {
      display:grid;
      grid-template-columns:repeat(2,1fr);
      gap:10px;
    }

    @media(max-width:850px) {
      .erlc-layout { grid-template-columns:1fr; }
    }
  `;

  document.head.append(style);

  const button = document.createElement("button");
  button.textContent = "ER:LC live map";

  tabs.insertBefore(
    button,
    document.getElementById("logout")
  );

  const panel = document.createElement("section");
  panel.id = "mapPanel";
  panel.hidden = true;

  panel.innerHTML = `
    <h2>ER:LC live map</h2>

    <p class="note">
      Green: staff · Blue: player · Purple: exempt owner
      · Red: possible AFK · Grey: stale data
    </p>

    <div id="erlcStatus" class="status">
      Loading server data…
    </div>

    <div class="erlc-layout">
      <div class="card">
        <div id="erlcMap" class="erlc-map">
          <img
            id="erlcImage"
            src="/api/erlc/map-image"
            alt="ERLC map"
          >

          <div
            id="erlcMapNote"
            class="erlc-note"
            hidden
          ></div>
        </div>

        <p id="erlcAlignment" class="note"></p>

        <div id="erlcSelected" class="record">
          Select a dot or a player.
        </div>
      </div>

      <div class="card">
        <h3>Players</h3>

        <input
          id="erlcSearch"
          aria-label="Search players"
          placeholder="Search players"
        >

        <div
          id="erlcRoster"
          class="erlc-roster"
        ></div>
      </div>
    </div>

    <article
      id="erlcManagement"
      class="card erlc-settings"
      hidden
    >
      <h3>Staff account links</h3>

      <p class="note">
        Management must check the Roblox identity before
        linking. In-game staff are detected automatically.
      </p>

      <form id="erlcLinkForm">
        <label>Discord member ID</label>

        <input
          name="discordId"
          required
          pattern="[0-9]{17,20}"
        >

        <label>Roblox user ID</label>

        <input
          name="robloxId"
          pattern="[0-9]{1,16}"
        >

        <label>Action</label>

        <select name="remove">
          <option value="false">Link or update</option>
          <option value="true">Remove link</option>
        </select>

        <div class="actions">
          <button>Save link</button>
        </div>
      </form>

      <div id="erlcLinks"></div>

      <h3 style="margin-top:24px">Map alignment</h3>

      <p class="note">
        These are the world coordinates at the left, right,
        top, and bottom edges of your map image.
        Default alignment is unverified.
        Check known landmarks before saving.
      </p>

      <form id="erlcMapForm">
        <div class="erlc-bounds">
          <div>
            <label>Left edge X</label>
            <input name="minX" type="number" step="any" required>
          </div>

          <div>
            <label>Right edge X</label>
            <input name="maxX" type="number" step="any" required>
          </div>

          <div>
            <label>Top edge Z</label>
            <input name="minZ" type="number" step="any" required>
          </div>

          <div>
            <label>Bottom edge Z</label>
            <input name="maxZ" type="number" step="any" required>
          </div>
        </div>

        <div class="actions">
          <button>Save alignment</button>
        </div>
      </form>
    </article>
  `;

  tools.append(panel);

  let me = null;
  let last = null;
  let busy = false;
  let imageLoaded = false;

  const el = (id) => document.getElementById(id);

  function show(message) {
    const result = el("result");
    result.hidden = false;
    result.textContent = message;
  }

  async function request(url, body) {
    const response = await fetch(url, {
      method: body ? "POST" : "GET",

      headers: body
        ? {
            "Content-Type": "application/json",
            "X-CSRF-Token": me.csrf,
          }
        : {},

      body: body
        ? JSON.stringify(body)
        : undefined,
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(
        data.error || "Request failed."
      );
    }

    return data;
  }

  function choose(player) {
    el("erlcSelected").textContent =
      `${player.name} (${player.id})\n` +
      `Team: ${player.team}\n` +
      `Street: ${player.street || "Unknown"} · Postal: ${player.postal || "Unknown"}\n` +
      `Coordinates: X ${player.x ?? "unavailable"}, Z ${player.z ?? "unavailable"}\n` +
      (
        player.exempt
          ? "Owner — exempt"
          : player.afk
            ? "Possible AFK"
            : player.staff
              ? "Staff"
              : "Player"
      ) +
      (last?.stale ? " — last known data" : "");
  }

  function draw() {
    if (!last) return;

    document.querySelectorAll(".erlc-dot").forEach(
      (dot) => dot.remove()
    );

    const roster = el("erlcRoster");
    roster.replaceChildren();

    const query = el("erlcSearch")
      .value
      .toLowerCase();

    let outside = 0;

    for (const player of last.players) {
      if (
        player.name.toLowerCase().includes(query) ||
        player.id.includes(query)
      ) {
        const row = document.createElement("button");
        row.type = "button";
        row.className = "erlc-person";

        row.textContent =
          player.name +
          (
            last.stale
              ? " · stale"
              : player.exempt
                ? " · owner"
                : player.afk
                  ? " · possible AFK"
                  : player.staff
                    ? " · staff"
                    : ""
          );

        row.onclick = () => choose(player);
        roster.append(row);
      }

      if (
        player.x === null ||
        player.z === null ||
        !imageLoaded
      ) {
        continue;
      }

      const x =
        (player.x - last.map.minX) /
        (last.map.maxX - last.map.minX);

      const z =
        (player.z - last.map.minZ) /
        (last.map.maxZ - last.map.minZ);

      if (
        x < 0 ||
        x > 1 ||
        z < 0 ||
        z > 1
      ) {
        outside++;
        continue;
      }

      const dot = document.createElement("button");
      dot.type = "button";

      dot.className =
        "erlc-dot " +
        (
          last.stale
            ? "stale"
            : player.exempt
              ? "owner"
              : player.afk
                ? "afk"
                : player.staff
                  ? "staff"
                  : ""
        );

      dot.style.left = x * 100 + "%";
      dot.style.top = z * 100 + "%";

      dot.title =
        player.name +
        (player.afk ? " · possible AFK" : "");

      dot.setAttribute("aria-label", dot.title);
      dot.onclick = () => choose(player);

      el("erlcMap").append(dot);
    }

    el("erlcAlignment").textContent =
      (
        last.map.verified
          ? "Custom alignment saved. Verify against known landmarks."
          : "Default alignment is unverified; check known locations before relying on dots."
      ) +
      (
        outside
          ? ` ${outside} players are outside the configured map bounds.`
          : ""
      );
  }

  el("erlcSearch").oninput = draw;

  el("erlcImage").onload = () => {
    imageLoaded = true;
    el("erlcMapNote").hidden = true;
    draw();
  };

  el("erlcImage").onerror = () => {
    imageLoaded = false;
    el("erlcMapNote").hidden = false;

    el("erlcMapNote").textContent =
      "Map background is not available. Save your current ERLC map image as erlc-map.png in FSS_bot and push it. Player coordinates remain available in the list.";
  };

  async function refresh() {
    if (
      panel.hidden ||
      tools.hidden ||
      busy
    ) {
      return;
    }

    busy = true;

    try {
      me ||= await request("/api/me");

      el("erlcManagement").hidden = !me.canManage;

      last = await request("/api/erlc");

      el("erlcStatus").textContent =
        !last.enabled
          ? "Add ERLC_API_KEY to the active Render Web Service and redeploy."
          : last.error
            ? last.error
            : !last.updatedAt
              ? "Waiting for the first ERLC response…"
              : `${last.players.length} players · Last updated ${new Date(last.updatedAt).toLocaleTimeString()}${last.stale ? " · STALE" : ""}`;

      if (
        me.canManage &&
        !el("erlcMapForm").dataset.loaded
      ) {
        for (const key of [
          "minX",
          "maxX",
          "minZ",
          "maxZ",
        ]) {
          el("erlcMapForm").elements[key].value =
            last.map[key];
        }

        el("erlcMapForm").dataset.loaded = "true";
      }

      draw();
    } catch (error) {
      el("erlcStatus").textContent = error.message;
    } finally {
      busy = false;
    }
  }

  async function links() {
    if (!me?.canManage) return;

    const items = await request("/api/erlc/links");

    el("erlcLinks").replaceChildren();

    for (const item of items) {
      const row = document.createElement("p");
      row.className = "note";

      row.textContent =
        `${item.discordId} → ${item.username} (${item.robloxId})`;

      el("erlcLinks").append(row);
    }
  }

  button.onclick = async () => {
    el("staffPanel").hidden = true;
    el("ticketsPanel").hidden = true;
    panel.hidden = false;

    await refresh();

    await links().catch(
      (error) => show(error.message)
    );

    el("erlcImage").src =
      "/api/erlc/map-image?t=" + Date.now();
  };

  tabs.querySelectorAll("[data-tab]").forEach(
    (tab) => {
      tab.addEventListener("click", () => {
        panel.hidden = true;
      });
    }
  );

  el("erlcLinkForm").onsubmit = async (event) => {
    event.preventDefault();

    try {
      const body = Object.fromEntries(
        new FormData(event.target)
      );

      body.remove = body.remove === "true";

      await request("/api/erlc/link", body);
      show("Staff account link saved.");

      await links();
      await refresh();
    } catch (error) {
      show(error.message);
    }
  };

  el("erlcMapForm").onsubmit = async (event) => {
    event.preventDefault();

    try {
      await request(
        "/api/erlc/map",
        Object.fromEntries(
          new FormData(event.target)
        )
      );

      show("Map alignment saved.");
      await refresh();
    } catch (error) {
      show(error.message);
    }
  };

  setInterval(
    () => void refresh(),
    15000
  );
})();