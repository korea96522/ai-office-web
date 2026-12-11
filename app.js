"use strict";

const CONFIG = window.AI_OFFICE_CONFIG;
const TOKEN_KEY = "ai-office-session";
const TURNS_KEY = "ai-office-meeting-turns";
const $ = (id) => document.getElementById(id);

let officeTimer = null;
let roomTimer = null;

function sessionToken() {
  return sessionStorage.getItem(TOKEN_KEY);
}

async function api(path, options = {}) {
  const resp = await fetch(CONFIG.RELAY_URL + path, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${sessionToken()}`,
      ...(options.headers || {}),
    },
  });
  if (resp.status === 401) {
    logout();
    throw new Error("session expired");
  }
  if (!resp.ok) throw new Error(`request failed: ${resp.status}`);
  return resp.json();
}

// ---------------------------------------------------------------- login ---
function showLogin(message = "") {
  $("app-view").hidden = true;
  $("login-view").hidden = false;
  $("login-error").textContent = message;
  stopPolling();
}

function showApp() {
  $("login-view").hidden = true;
  $("app-view").hidden = false;
  startPolling();
  refreshOffice();
  refreshRoom();
}

function logout() {
  sessionStorage.removeItem(TOKEN_KEY);
  showLogin();
}

async function onGoogleCredential(response) {
  try {
    const resp = await fetch(CONFIG.RELAY_URL + "/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id_token: response.credential }),
    });
    if (!resp.ok) throw new Error("login rejected");
    const data = await resp.json();
    sessionStorage.setItem(TOKEN_KEY, data.session_token);
    showApp();
  } catch {
    showLogin("로그인에 실패했어요. 허용된 계정인지 확인하세요.");
  }
}

function initGoogle() {
  if (!window.google?.accounts?.id) {
    setTimeout(initGoogle, 200);
    return;
  }
  google.accounts.id.initialize({
    client_id: CONFIG.GOOGLE_CLIENT_ID,
    callback: onGoogleCredential,
  });
  google.accounts.id.renderButton($("google-button"), { theme: "outline", size: "large" });
}

// -------------------------------------------------------------- rendering ---
const MEETING_HEADER = /^\[자동 회의 (\d+)\/(\d+)\]\s*/;

function stripMeetingHeader(text) {
  return text.replace(MEETING_HEADER, "");
}

function speakerOf(item, kind) {
  // kind: "message" (the prompt side) or "reply" (the agent side)
  if (kind === "reply") {
    return item.source === "pickle"
      ? { cls: "pickle", name: "피클 AI", avatar: "피" }
      : { cls: "muse", name: "메타 뮤즈", avatar: "뮤" };
  }
  return { cls: "me", name: "나", avatar: "나" };
}

function bubbleRow(item, kind, text) {
  const who = speakerOf(item, kind);
  const row = document.createElement("div");
  row.className = `row ${who.cls}`;

  const avatar = document.createElement("div");
  avatar.className = "avatar";
  avatar.textContent = who.avatar;

  const wrap = document.createElement("div");
  wrap.className = "bubble-wrap";
  const name = document.createElement("div");
  name.className = "name";
  name.textContent = who.name;
  if (item.meeting_id && item.max_turns >= 2) {
    const badge = document.createElement("span");
    badge.className = "badge";
    badge.textContent = `회의 ${item.turn_index}/${item.max_turns}`;
    name.appendChild(badge);
  }
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  bubble.textContent = text;

  wrap.append(name, bubble);
  row.append(avatar, wrap);
  return row;
}

function renderFeed(container, items) {
  container.replaceChildren();
  for (const item of items) {
    const isRelayTurn = item.meeting_id && item.turn_index >= 2;
    if (isRelayTurn) {
      // Turns 2+ relay the previous answer; collapse into a center badge.
      const badge = document.createElement("div");
      badge.className = "relay-badge";
      badge.textContent = `🤝 회의 ${item.turn_index}/${item.max_turns} · 상대 답변 전달 중`;
      container.appendChild(badge);
    } else {
      container.appendChild(bubbleRow(item, "message", stripMeetingHeader(item.message)));
    }
    if (item.status === "done" && item.reply) {
      container.appendChild(bubbleRow(item, "reply", item.reply));
    }
  }
  container.scrollTop = container.scrollHeight;
}

// ---------------------------------------------------------------- office ---
async function refreshOffice() {
  try {
    const { items } = await api("/api/muse-chat/replies");
    renderFeed($("office-replies"), items);
    const unacked = items.filter((i) => !i.acked).map((i) => i.id);
    if (unacked.length) {
      // Shown on screen -> ack immediately.
      await api("/api/muse-chat/ack", {
        method: "POST",
        body: JSON.stringify({ ids: unacked }),
      });
    }
  } catch { /* polling retries */ }
}

$("office-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = $("office-message").value.trim();
  if (!message) return;
  await api("/api/muse-chat/send", {
    method: "POST",
    body: JSON.stringify({ message, target: $("office-target").value, meeting_turns: 1 }),
  });
  $("office-message").value = "";
  refreshOffice();
});

// ------------------------------------------------------------------ room ---
async function refreshRoom() {
  try {
    const { items } = await api("/api/agent-chat/feed");
    renderFeed($("room-feed"), items);
    const waiting = items.some((i) => i.status === "pending");
    $("room-status").textContent = waiting ? "다음 답변을 기다려요" : "";
  } catch { /* polling retries */ }
}

function syncTurnPicker() {
  const meeting = document.querySelector('input[name="room-mode"]:checked').value === "meeting";
  $("turn-picker").hidden = !meeting;
}

document.querySelectorAll('input[name="room-mode"]').forEach((el) =>
  el.addEventListener("change", syncTurnPicker)
);
document.querySelectorAll('input[name="room-turns"]').forEach((el) =>
  el.addEventListener("change", () => sessionStorage.setItem(TURNS_KEY, el.value))
);

$("room-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const message = $("room-message").value.trim();
  if (!message) return;
  const meeting = document.querySelector('input[name="room-mode"]:checked').value === "meeting";
  const turns = meeting
    ? Number(document.querySelector('input[name="room-turns"]:checked').value)
    : 1;
  await api("/api/muse-chat/send", {
    method: "POST",
    body: JSON.stringify({ message, target: "muse", meeting_turns: turns }),
  });
  $("room-message").value = "";
  refreshRoom();
});

// ------------------------------------------------------------------ tabs ---
function selectTab(room) {
  $("tab-office").setAttribute("aria-selected", String(!room));
  $("tab-room").setAttribute("aria-selected", String(room));
  $("panel-office").hidden = room;
  $("panel-room").hidden = !room;
}
$("tab-office").addEventListener("click", () => selectTab(false));
$("tab-room").addEventListener("click", () => selectTab(true));
$("logout").addEventListener("click", logout);

// --------------------------------------------------------------- polling ---
function startPolling() {
  stopPolling();
  officeTimer = setInterval(refreshOffice, 25_000);
  roomTimer = setInterval(refreshRoom, 28_000);
}
function stopPolling() {
  clearInterval(officeTimer);
  clearInterval(roomTimer);
}

// ------------------------------------------------------------------ init ---
const savedTurns = sessionStorage.getItem(TURNS_KEY);
if (savedTurns) {
  const radio = document.querySelector(`input[name="room-turns"][value="${savedTurns}"]`);
  if (radio) radio.checked = true;
}
syncTurnPicker();
initGoogle();
if (sessionToken()) showApp(); else showLogin();
