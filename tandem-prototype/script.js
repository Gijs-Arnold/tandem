const rawConfig = window.TANDEM_CONFIG || {};
const SUPABASE_URL = normalizeSupabaseUrl(rawConfig.SUPABASE_URL || "");
const SUPABASE_ANON_KEY = rawConfig.SUPABASE_ANON_KEY || "";
const SESSION_KEY = "tandem.session.v1";
const checkEmojiOptions = ["☁️", "🌤️", "☀️", "🫶", "✨"];

const state = {
  session: readSession(),
  profile: null,
  partnership: null,
  partnerProfile: null,
  todayKey: toDateKey(new Date()),
  yesterdayKey: toDateKey(addDays(new Date(), -1)),
  currentMonth: new Date(),
  selectedDay: new Date().getDate(),
  selectedMood: 4,
  selectedEnergy: 4,
  selectedEmoji: "🌤️",
  ownCheckin: null,
  ownCycle: null,
  partnerCheckinToday: null,
  partnerCheckinYesterday: null,
  partnerCycleToday: null,
  messages: [],
  calendarEntries: [],
  reactionTargetMessage: null,
};

function normalizeSupabaseUrl(value) {
  return value
    .trim()
    .replace(/\/rest\/v1\/?$/, "")
    .replace(/\/$/, "");
}

function readSession() {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || "null");
  } catch {
    return null;
  }
}

function saveSession(session) {
  state.session = session;
  if (session) {
    localStorage.setItem(SESSION_KEY, JSON.stringify(session));
  } else {
    localStorage.removeItem(SESSION_KEY);
  }
}

function setMode(mode) {
  document.body.classList.remove("auth-mode", "pair-mode", "app-mode");
  document.body.classList.add(`${mode}-mode`);
}

function setStatus(id, message, isError = false) {
  const element = document.getElementById(id);
  if (!element) return;
  element.textContent = message;
  element.classList.toggle("is-error", isError);
}

function requireConfig() {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error("Missing Supabase URL or anon key in config.js.");
  }
}

function authHeaders(useSession = false, extra = {}) {
  const headers = {
    apikey: SUPABASE_ANON_KEY,
    "Content-Type": "application/json",
    ...extra,
  };

  if (useSession && state.session?.access_token) {
    headers.Authorization = `Bearer ${state.session.access_token}`;
  }

  return headers;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, options);
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;

  if (!response.ok) {
    const message = data?.msg || data?.message || data?.error_description || data?.hint || response.statusText;
    throw new Error(message);
  }

  return data;
}

async function authRequest(path, body) {
  requireConfig();
  return requestJson(`${SUPABASE_URL}/auth/v1${path}`, {
    method: "POST",
    headers: authHeaders(false),
    body: JSON.stringify(body),
  });
}

async function restRequest(path, options = {}) {
  requireConfig();
  const headers = authHeaders(true, options.headers || {});
  return requestJson(`${SUPABASE_URL}/rest/v1${path}`, {
    ...options,
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
}

async function login(email, password) {
  const session = await authRequest("/token?grant_type=password", { email, password });
  saveSession(session);
  await bootstrap();
}

async function signup(email, password) {
  const result = await authRequest("/signup", {
    email,
    password,
    data: {
      display_name: email.split("@")[0],
    },
  });

  if (result.access_token) {
    saveSession(result);
    await bootstrap();
    return;
  }

  setStatus("auth-status", "Account created. Check your email if Supabase asks for confirmation, then log in.");
}

async function resetPassword(email) {
  await authRequest("/recover", {
    email,
    redirect_to: window.location.origin,
  });
  setStatus("auth-status", "Password reset email sent.");
}

function logout() {
  saveSession(null);
  state.profile = null;
  state.partnership = null;
  state.partnerProfile = null;
  setMode("auth");
}

async function bootstrap() {
  updateTodayLabel();

  if (!state.session?.access_token || !state.session?.user?.id) {
    setMode("auth");
    return;
  }

  try {
    state.profile = await ensureProfile();
    state.partnership = await loadPartnership();

    if (!state.partnership) {
      renderPairing();
      setMode("pair");
      return;
    }

    const partnerId = getPartnerId();
    state.partnerProfile = await loadProfile(partnerId);
    setMode("app");
    await refreshAppData();
  } catch (error) {
    setMode("auth");
    setStatus("auth-status", error.message, true);
  }
}

async function ensureProfile() {
  const user = state.session.user;
  const existing = await loadProfile(user.id);
  if (existing) return existing;

  const displayName = user.user_metadata?.display_name || user.email?.split("@")[0] || "You";
  const rows = await restRequest("/profiles?on_conflict=id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: {
      id: user.id,
      display_name: displayName,
      avatar_emoji: "🌤️",
      has_cycle: true,
      cycle_sharing_enabled: false,
    },
  });
  return rows[0];
}

async function loadProfile(userId) {
  const rows = await restRequest(`/profiles?select=*&id=eq.${encodeURIComponent(userId)}&limit=1`);
  return rows[0] || null;
}

async function loadPartnership() {
  const userId = state.session.user.id;
  const rows = await restRequest(
    `/partnerships?select=*&status=eq.active&or=(user_one.eq.${userId},user_two.eq.${userId})&limit=1`
  );
  return rows[0] || null;
}

function getPartnerId() {
  const userId = state.session.user.id;
  if (!state.partnership) return null;
  return state.partnership.user_one === userId ? state.partnership.user_two : state.partnership.user_one;
}

async function createInviteCode() {
  const code = generateInviteCode();
  await restRequest("/invite_codes", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: {
      code,
      creator_id: state.session.user.id,
    },
  });
  document.getElementById("invite-output").textContent = code;
  setStatus("pair-status", "Share this code with your partner.");
}

async function joinInviteCode(code) {
  const normalizedCode = code.trim().toUpperCase();
  if (!normalizedCode) {
    setStatus("pair-status", "Enter an invite code.", true);
    return;
  }

  const rows = await restRequest(
    `/invite_codes?select=*&code=eq.${encodeURIComponent(normalizedCode)}&used_by=is.null&limit=1`
  );
  const invite = rows[0];

  if (!invite) {
    setStatus("pair-status", "That invite code was not found or was already used.", true);
    return;
  }

  if (invite.creator_id === state.session.user.id) {
    setStatus("pair-status", "Use this code on your partner's account, not your own.", true);
    return;
  }

  await restRequest(`/invite_codes?id=eq.${invite.id}&used_by=is.null`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: {
      used_by: state.session.user.id,
      used_at: new Date().toISOString(),
    },
  });

  await restRequest("/partnerships", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: {
      user_one: invite.creator_id,
      user_two: state.session.user.id,
      status: "active",
    },
  });

  setStatus("pair-status", "Paired. Loading Tandem...");
  await bootstrap();
}

function generateInviteCode() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => alphabet[byte % alphabet.length]).join("");
}

async function refreshAppData() {
  await Promise.all([
    loadDailyData(),
    loadMessagesForDate(state.todayKey),
    loadCalendarData(),
  ]);

  syncInputsFromState();
  renderHome();
  renderMessages();
  renderCalendar();
  renderDayDetail();
  renderSettings();
}

async function loadDailyData() {
  const userId = state.session.user.id;
  const partnerId = getPartnerId();
  const [
    ownCheckin,
    ownCycle,
    partnerToday,
    partnerYesterday,
    partnerCycleToday,
  ] = await Promise.all([
    loadCheckin(userId, state.todayKey),
    loadCycleEntry(userId, state.todayKey),
    loadCheckin(partnerId, state.todayKey),
    loadCheckin(partnerId, state.yesterdayKey),
    loadCycleEntry(partnerId, state.todayKey),
  ]);

  state.ownCheckin = ownCheckin;
  state.ownCycle = ownCycle;
  state.partnerCheckinToday = partnerToday;
  state.partnerCheckinYesterday = partnerYesterday;
  state.partnerCycleToday = partnerCycleToday;
}

async function loadCheckin(userId, dateKey) {
  const rows = await restRequest(
    `/daily_checkins?select=*&user_id=eq.${userId}&date_key=eq.${dateKey}&limit=1`
  );
  return rows[0] || null;
}

async function loadCycleEntry(userId, dateKey) {
  const rows = await restRequest(
    `/cycle_entries?select=*&user_id=eq.${userId}&date_key=eq.${dateKey}&limit=1`
  );
  return rows[0] || null;
}

async function saveUpdate() {
  const userId = state.session.user.id;
  await restRequest("/daily_checkins?on_conflict=user_id,date_key", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: {
      user_id: userId,
      date_key: state.todayKey,
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      mood_value: state.selectedMood,
      energy_value: state.selectedEnergy,
      emoji: state.selectedEmoji,
    },
  });

  if (state.profile?.has_cycle) {
    const selectedSymptoms = Array.from(document.querySelectorAll("[data-symptom].is-selected"), (button) =>
      button.textContent.trim()
    );
    await restRequest("/cycle_entries?on_conflict=user_id,date_key", {
      method: "POST",
      headers: { Prefer: "resolution=merge-duplicates,return=representation" },
      body: {
        user_id: userId,
        date_key: state.todayKey,
        period_today: document.getElementById("period-today").checked,
        symptoms: selectedSymptoms,
        notes: document.querySelector("#cycle-entry-section textarea").value.trim(),
      },
    });
  }

  document.getElementById("saved-pill").textContent = "Saved";
  await refreshAppData();
  showScreen("home");
}

async function updateProfileSettings() {
  const hasCycle = document.getElementById("has-cycle-toggle").checked;
  const shareCycle = hasCycle && document.getElementById("settings-cycle-share").checked;
  const rows = await restRequest(`/profiles?id=eq.${state.session.user.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: {
      has_cycle: hasCycle,
      cycle_sharing_enabled: shareCycle,
    },
  });
  state.profile = rows[0] || state.profile;
  syncCycleSettings();
}

async function loadMessagesForDate(dateKey) {
  if (!state.partnership) return;
  const rows = await restRequest(
    `/daily_messages?select=*&partnership_id=eq.${state.partnership.id}&date_key=eq.${dateKey}&order=created_at.asc`
  );
  const activeMessages = rows.filter((message) => !message.deleted_at);
  const ids = activeMessages.map((message) => message.id);
  const reactions = ids.length
    ? await restRequest(`/message_reactions?select=*&message_id=in.(${ids.join(",")})`)
    : [];

  state.messages = activeMessages.map((message) => ({
    ...message,
    reaction: reactions.find((reaction) => reaction.message_id === message.id && reaction.user_id === state.session.user.id),
  }));
}

async function addMessage(body) {
  await restRequest("/daily_messages", {
    method: "POST",
    headers: { Prefer: "return=representation" },
    body: {
      partnership_id: state.partnership.id,
      date_key: state.todayKey,
      sender_id: state.session.user.id,
      body,
    },
  });
  await loadMessagesForDate(state.todayKey);
  renderMessages();
  renderHome();
}

async function editMessage(message) {
  const updated = window.prompt("Edit message", message.body);
  if (updated === null || !updated.trim()) return;
  await restRequest(`/daily_messages?id=eq.${message.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: { body: updated.trim() },
  });
  await loadMessagesForDate(state.todayKey);
  renderMessages();
}

async function deleteMessage(message) {
  await restRequest(`/daily_messages?id=eq.${message.id}`, {
    method: "PATCH",
    headers: { Prefer: "return=representation" },
    body: {
      body: "",
      deleted_at: new Date().toISOString(),
    },
  });
  await loadMessagesForDate(state.todayKey);
  renderMessages();
  renderHome();
}

async function setReaction(message, emoji) {
  await restRequest("/message_reactions?on_conflict=message_id,user_id", {
    method: "POST",
    headers: { Prefer: "resolution=merge-duplicates,return=representation" },
    body: {
      message_id: message.id,
      user_id: state.session.user.id,
      emoji,
    },
  });

  await loadMessagesForDate(state.todayKey);
  renderMessages();
}

async function removeReaction(message) {
  await restRequest(`/message_reactions?message_id=eq.${message.id}&user_id=eq.${state.session.user.id}`, {
    method: "DELETE",
  });

  await loadMessagesForDate(state.todayKey);
  renderMessages();
}

async function loadCalendarData() {
  const userId = state.session.user.id;
  const partnerId = getPartnerId();
  const start = monthStartKey(state.currentMonth);
  const end = monthEndKey(state.currentMonth);

  state.calendarEntries = await restRequest(
    `/daily_checkins?select=*&date_key=gte.${start}&date_key=lte.${end}&user_id=in.(${userId},${partnerId})`
  );
}

function syncInputsFromState() {
  if (state.ownCheckin) {
    state.selectedMood = state.ownCheckin.mood_value;
    state.selectedEnergy = state.ownCheckin.energy_value;
    state.selectedEmoji = state.ownCheckin.emoji || "🌤️";
    document.getElementById("saved-pill").textContent = "Saved";
    document.querySelector('[data-screen="home"] .primary-action').textContent = "Edit update";
  }

  selectButton("[data-mood]", String(state.selectedMood));
  selectButton("[data-energy]", String(state.selectedEnergy));
  selectButton("[data-check-emoji]", state.selectedEmoji);

  if (state.ownCycle) {
    document.getElementById("period-today").checked = state.ownCycle.period_today;
    document.querySelector("#cycle-entry-section textarea").value = state.ownCycle.notes || "";
    document.querySelectorAll("[data-symptom]").forEach((button) => {
      button.classList.toggle("is-selected", state.ownCycle.symptoms?.includes(button.textContent.trim()));
    });
  }
}

function renderHome() {
  const partnerName = state.partnerProfile?.display_name || "Partner";
  const checkin = state.partnerCheckinToday || state.partnerCheckinYesterday;
  const isStale = !state.partnerCheckinToday && Boolean(state.partnerCheckinYesterday);
  const noUpdate = !checkin;

  document.querySelector('[data-screen="home"] .eyebrow').textContent = partnerName;
  document.querySelector(".avatar-button span").textContent = initialFor(state.profile?.display_name || "You");

  const panel = document.getElementById("partner-status");
  panel.classList.toggle("is-stale", isStale || noUpdate);

  setMoodClass(document.querySelector(".mood-orb"), checkin?.mood_value || 3);
  renderEnergyDots(checkin?.energy_value || 0);
  document.querySelector(".big-emoji").textContent = checkin?.emoji || "·";

  const updatedText = checkin?.updated_at ? `Updated ${formatTime(checkin.updated_at)}` : "No update yet";
  document.getElementById("status-date").textContent = isStale ? `Yesterday ${formatTime(checkin.updated_at)}` : updatedText;
  document.getElementById("status-privacy").textContent = state.partnerCycleToday ? "Cycle shared" : "Cycle private";

  const latestPartnerMessage = [...state.messages].reverse().find((message) => message.sender_id === getPartnerId());
  document.getElementById("partner-message").textContent = latestPartnerMessage?.body || "No message for today yet.";

  renderPartnerCycle();
  renderStaleOverlay(isStale, noUpdate);
  renderWidget(Boolean(state.partnerCheckinToday), partnerName, checkin?.mood_value || 3);
}

function renderPartnerCycle() {
  const cycleStrip = document.getElementById("cycle-strip");
  cycleStrip.replaceChildren();

  if (!state.partnerCycleToday) {
    cycleStrip.hidden = true;
    return;
  }

  cycleStrip.hidden = false;
  const items = [
    `Period: ${state.partnerCycleToday.period_today ? "yes" : "no"}`,
    ...(state.partnerCycleToday.symptoms || []),
  ];

  if (state.partnerCycleToday.notes) {
    items.push("Notes shared");
  }

  items.forEach((item) => {
    const span = document.createElement("span");
    span.textContent = item;
    cycleStrip.append(span);
  });
}

function renderStaleOverlay(isStale, noUpdate) {
  const overlay = document.getElementById("stale-overlay");
  const strong = overlay.querySelector("strong");
  const span = overlay.querySelector("span");

  if (noUpdate) {
    strong.textContent = "No update yet";
    span.textContent = "Waiting for today's signal";
    return;
  }

  strong.textContent = isStale ? "Yesterday shown" : "";
  span.textContent = isStale ? "Waiting for today's update" : "";
}

function renderWidget(hasToday, partnerName, moodValue) {
  [document.getElementById("mini-widget"), document.getElementById("settings-widget")].forEach((widget) => {
    const dot = widget.querySelector(".mini-widget-dot");
    widget.classList.toggle("is-waiting", !hasToday);
    dot.hidden = !hasToday;
    setMoodClass(dot, moodValue);
  });
  const text = hasToday ? `${partnerName} today` : `Ask ${partnerName} for update`;
  document.getElementById("mini-widget-text").textContent = text;
  document.getElementById("settings-widget-text").textContent = text;
}

function renderMessages() {
  const list = document.getElementById("message-list");
  list.replaceChildren();

  if (!state.messages.length) {
    const empty = document.createElement("p");
    empty.className = "detail-copy";
    empty.textContent = "No messages for today yet.";
    list.append(empty);
    return;
  }

  state.messages.forEach((message) => {
    const isYou = message.sender_id === state.session.user.id;
    const item = document.createElement("article");
    item.className = `message ${isYou ? "is-you" : "is-partner"}`;

    const meta = document.createElement("div");
    meta.className = "message-meta";
    meta.textContent = `${isYou ? "You" : state.partnerProfile?.display_name || "Partner"} ${formatTime(message.created_at)}`;

    const bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = message.body;

    item.append(meta, bubble);

    if (isYou) {
      const actions = document.createElement("div");
      actions.className = "message-actions";
      actions.append(createSmallButton("Edit", () => editMessage(message)));
      actions.append(createSmallButton("Delete", () => deleteMessage(message)));
      item.append(actions);
    } else {
      const reactions = document.createElement("div");
      reactions.className = "reaction-row";

      const currentEmoji = message.reaction?.emoji;
      const reactionButton = createSmallButton(currentEmoji || "React", () => openReactionSheet(message));
      reactionButton.classList.add("reaction-picker-button");
      reactionButton.setAttribute(
        "aria-label",
        currentEmoji ? `Change reaction from ${currentEmoji}` : "Choose any emoji reaction"
      );
      reactionButton.classList.toggle("is-selected", Boolean(currentEmoji));
      reactions.append(reactionButton);

      if (currentEmoji) {
        reactions.append(createSmallButton("Remove", () => removeReaction(message)));
      }

      item.append(reactions);
    }

    list.append(item);
  });
}

function renderCalendar() {
  const grid = document.getElementById("calendar-grid");
  const month = state.currentMonth;
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  const daysInMonth = new Date(year, monthIndex + 1, 0).getDate();
  const firstDay = new Date(year, monthIndex, 1);
  const leadingBlankCount = (firstDay.getDay() + 6) % 7;

  document.getElementById("calendar-title").textContent = month.toLocaleDateString([], {
    month: "long",
    year: "numeric",
  });

  grid.replaceChildren();

  for (let i = 0; i < leadingBlankCount; i += 1) {
    const blank = document.createElement("button");
    blank.type = "button";
    blank.className = "is-outside";
    blank.tabIndex = -1;
    blank.setAttribute("aria-hidden", "true");
    grid.append(blank);
  }

  for (let day = 1; day <= daysInMonth; day += 1) {
    const dayKey = toDateKey(new Date(year, monthIndex, day));
    const you = state.calendarEntries.find(
      (entry) => entry.user_id === state.session.user.id && entry.date_key === dayKey
    );
    const partner = state.calendarEntries.find(
      (entry) => entry.user_id === getPartnerId() && entry.date_key === dayKey
    );

    const dayButton = document.createElement("button");
    dayButton.type = "button";
    dayButton.classList.toggle("is-selected", day === state.selectedDay);
    dayButton.setAttribute("aria-label", month.toLocaleDateString([], { month: "long" }) + ` ${day}`);
    dayButton.addEventListener("click", async () => {
      state.selectedDay = day;
      renderCalendar();
      await renderDayDetail();
    });

    const number = document.createElement("span");
    number.className = "calendar-day-number";
    number.textContent = String(day);

    const moods = document.createElement("span");
    moods.className = "calendar-moods";
    [you?.mood_value, partner?.mood_value].forEach((mood) => {
      const dot = document.createElement("span");
      if (mood) dot.className = `mood-${mood}`;
      moods.append(dot);
    });

    dayButton.append(number, moods);
    grid.append(dayButton);
  }
}

async function renderDayDetail() {
  const detail = document.getElementById("day-detail");
  const dayKey = selectedDateKey();
  const you = state.calendarEntries.find((entry) => entry.user_id === state.session.user.id && entry.date_key === dayKey);
  const partner = state.calendarEntries.find((entry) => entry.user_id === getPartnerId() && entry.date_key === dayKey);
  const messages = await restRequest(
    `/daily_messages?select=id&partnership_id=eq.${state.partnership.id}&date_key=eq.${dayKey}&deleted_at=is.null`
  );

  detail.replaceChildren();

  const eyebrow = document.createElement("p");
  eyebrow.className = "eyebrow";
  eyebrow.textContent = "Selected day";

  const title = document.createElement("h3");
  title.textContent = new Date(`${dayKey}T12:00:00`).toLocaleDateString([], {
    month: "long",
    day: "numeric",
  });

  const copy = document.createElement("p");
  copy.className = "detail-copy";
  copy.textContent = `${messages.length} message${messages.length === 1 ? "" : "s"} logged for this day.`;

  detail.append(
    eyebrow,
    title,
    createDaySummary("You", you?.mood_value, you?.energy_value),
    createDaySummary(state.partnerProfile?.display_name || "Partner", partner?.mood_value, partner?.energy_value),
    copy
  );
}

function renderSettings() {
  document.getElementById("has-cycle-toggle").checked = Boolean(state.profile?.has_cycle);
  document.getElementById("settings-cycle-share").checked = Boolean(state.profile?.cycle_sharing_enabled);
  syncCycleSettings();
}

function renderPairing() {
  document.getElementById("invite-output").textContent = "No code yet";
  setStatus("pair-status", "");
}

function createDaySummary(name, mood, energy) {
  const row = document.createElement("div");
  row.className = "day-summary-row";

  const dot = document.createElement("span");
  dot.className = `summary-dot ${mood ? `mood-${mood}` : ""}`;

  const label = document.createElement("span");
  label.textContent = name;

  const value = document.createElement("strong");
  value.textContent = energy ? `Energy ${energy}` : "No update";

  row.append(dot, label, value);
  return row;
}

function createSmallButton(label, onClick) {
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  button.addEventListener("click", async () => {
    try {
      await onClick();
    } catch (error) {
      window.alert(error.message);
    }
  });
  return button;
}

function openReactionSheet(message) {
  state.reactionTargetMessage = message;
  const sheet = document.getElementById("reaction-sheet");
  const input = document.getElementById("reaction-input");
  const removeButton = document.getElementById("reaction-remove-button");

  input.value = message.reaction?.emoji || "";
  removeButton.hidden = !message.reaction;
  sheet.hidden = false;
  window.setTimeout(() => input.focus(), 0);
}

function closeReactionSheet() {
  state.reactionTargetMessage = null;
  document.getElementById("reaction-sheet").hidden = true;
}

function normalizeEmojiInput(value) {
  const trimmed = value.trim();
  if (!trimmed) return "";

  if (typeof Intl !== "undefined" && Intl.Segmenter) {
    const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
    const firstSegment = segmenter.segment(trimmed)[Symbol.iterator]().next().value;
    return firstSegment?.segment || "";
  }

  return Array.from(trimmed)[0] || "";
}

async function saveReactionFromSheet() {
  const message = state.reactionTargetMessage;
  const input = document.getElementById("reaction-input");
  const emoji = normalizeEmojiInput(input.value);

  if (!message) return;

  if (!emoji) {
    input.focus();
    return;
  }

  if (message.reaction?.emoji !== emoji) {
    await setReaction(message, emoji);
  }

  closeReactionSheet();
}

async function removeReactionFromSheet() {
  const message = state.reactionTargetMessage;
  if (!message) return;

  await removeReaction(message);
  closeReactionSheet();
}

function showScreen(name) {
  document.querySelectorAll("[data-screen]").forEach((screen) => {
    screen.classList.toggle("is-active", screen.dataset.screen === name);
  });

  document.querySelectorAll(".tabbar [data-tab-target]").forEach((button) => {
    button.classList.toggle("is-active", button.dataset.tabTarget === name);
  });

  if (name === "chat") {
    loadMessagesForDate(state.todayKey).then(renderMessages).catch((error) => window.alert(error.message));
  }

  if (name === "calendar") {
    loadCalendarData()
      .then(() => {
        renderCalendar();
        return renderDayDetail();
      })
      .catch((error) => window.alert(error.message));
  }
}

function selectButton(selector, value) {
  document.querySelectorAll(selector).forEach((button) => {
    const buttonValue = button.dataset.mood || button.dataset.energy || button.dataset.checkEmoji;
    const isSelected = buttonValue === value;
    button.classList.toggle("is-selected", isSelected);
    if (button.getAttribute("role") === "radio") {
      button.setAttribute("aria-checked", String(isSelected));
    }
  });
}

function renderEnergyDots(value) {
  document.querySelectorAll(".energy-dots span").forEach((dot, index) => {
    dot.classList.toggle("is-filled", index < value);
  });
  document.querySelector(".energy-dots").setAttribute("aria-label", `Energy ${value || 0} of 5`);
}

function setMoodClass(element, mood) {
  if (!element) return;
  element.classList.remove("mood-1", "mood-2", "mood-3", "mood-4", "mood-5");
  element.classList.add(`mood-${mood}`);
}

function syncCycleSettings() {
  const hasCycle = document.getElementById("has-cycle-toggle").checked;
  const settingsShare = document.getElementById("settings-cycle-share");
  const entryShare = document.getElementById("cycle-share-toggle");
  const entrySection = document.getElementById("cycle-entry-section");

  if (state.profile) {
    entryShare.checked = Boolean(state.profile.cycle_sharing_enabled);
  }

  entrySection.hidden = !hasCycle;
  settingsShare.disabled = !hasCycle;
  entryShare.disabled = !hasCycle;

  if (!hasCycle) {
    settingsShare.checked = false;
    entryShare.checked = false;
  }
}

function updateTodayLabel() {
  document.getElementById("today-label").textContent = new Date().toLocaleDateString([], {
    weekday: "long",
    month: "long",
    day: "numeric",
  });
}

function toDateKey(date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function selectedDateKey() {
  return toDateKey(new Date(state.currentMonth.getFullYear(), state.currentMonth.getMonth(), state.selectedDay));
}

function monthStartKey(date) {
  return toDateKey(new Date(date.getFullYear(), date.getMonth(), 1));
}

function monthEndKey(date) {
  return toDateKey(new Date(date.getFullYear(), date.getMonth() + 1, 0));
}

function addDays(date, days) {
  const copy = new Date(date);
  copy.setDate(copy.getDate() + days);
  return copy;
}

function formatTime(value) {
  return new Date(value).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function initialFor(name) {
  return (name || "?").trim().slice(0, 1).toUpperCase();
}

document.getElementById("auth-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  setStatus("auth-status", "Logging in...");
  try {
    await login(email, password);
  } catch (error) {
    setStatus("auth-status", error.message, true);
  }
});

document.getElementById("signup-button").addEventListener("click", async () => {
  const email = document.getElementById("auth-email").value.trim();
  const password = document.getElementById("auth-password").value;
  setStatus("auth-status", "Creating account...");
  try {
    await signup(email, password);
  } catch (error) {
    setStatus("auth-status", error.message, true);
  }
});

document.getElementById("reset-password-button").addEventListener("click", async () => {
  const email = document.getElementById("auth-email").value.trim();
  if (!email) {
    setStatus("auth-status", "Enter your email first.", true);
    return;
  }
  try {
    await resetPassword(email);
  } catch (error) {
    setStatus("auth-status", error.message, true);
  }
});

document.getElementById("create-invite-button").addEventListener("click", async () => {
  try {
    await createInviteCode();
  } catch (error) {
    setStatus("pair-status", error.message, true);
  }
});

document.getElementById("join-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  setStatus("pair-status", "Joining...");
  try {
    await joinInviteCode(document.getElementById("invite-code-input").value);
  } catch (error) {
    setStatus("pair-status", error.message, true);
  }
});

document.getElementById("refresh-pairing-button").addEventListener("click", () => bootstrap());
document.getElementById("logout-from-pairing-button").addEventListener("click", logout);
document.getElementById("logout-button").addEventListener("click", logout);

document.querySelectorAll("[data-tab-target]").forEach((button) => {
  button.addEventListener("click", () => showScreen(button.dataset.tabTarget));
});

document.getElementById("refresh-home-button").addEventListener("click", () => {
  refreshAppData().catch((error) => window.alert(error.message));
});

document.querySelectorAll("[data-mood]").forEach((button) => {
  button.addEventListener("click", () => {
    state.selectedMood = Number(button.dataset.mood);
    selectButton("[data-mood]", button.dataset.mood);
  });
});

document.querySelectorAll("[data-energy]").forEach((button) => {
  button.addEventListener("click", () => {
    state.selectedEnergy = Number(button.dataset.energy);
    selectButton("[data-energy]", button.dataset.energy);
  });
});

document.querySelectorAll("[data-check-emoji]").forEach((button) => {
  button.addEventListener("click", () => {
    state.selectedEmoji = button.dataset.checkEmoji;
    selectButton("[data-check-emoji]", button.dataset.checkEmoji);
  });
});

document.querySelectorAll("[data-symptom]").forEach((button) => {
  button.addEventListener("click", () => button.classList.toggle("is-selected"));
});

document.getElementById("save-update").addEventListener("click", async () => {
  try {
    await saveUpdate();
  } catch (error) {
    window.alert(error.message);
  }
});

document.getElementById("message-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.getElementById("message-input");
  const body = input.value.trim();
  if (!body) return;

  try {
    await addMessage(body);
    input.value = "";
  } catch (error) {
    window.alert(error.message);
  }
});

document.getElementById("reaction-save-button").addEventListener("click", async () => {
  try {
    await saveReactionFromSheet();
  } catch (error) {
    window.alert(error.message);
  }
});

document.getElementById("reaction-remove-button").addEventListener("click", async () => {
  try {
    await removeReactionFromSheet();
  } catch (error) {
    window.alert(error.message);
  }
});

document.getElementById("reaction-cancel-button").addEventListener("click", closeReactionSheet);
document.getElementById("reaction-cancel-backdrop").addEventListener("click", closeReactionSheet);

document.getElementById("reaction-input").addEventListener("keydown", (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    saveReactionFromSheet().catch((error) => window.alert(error.message));
  }

  if (event.key === "Escape") {
    closeReactionSheet();
  }
});

document.getElementById("theme-toggle").addEventListener("change", (event) => {
  document.body.classList.toggle("theme-dark", event.target.checked);
  document.body.classList.toggle("theme-light", !event.target.checked);
});

document.getElementById("has-cycle-toggle").addEventListener("change", () => {
  updateProfileSettings().catch((error) => window.alert(error.message));
});

document.getElementById("settings-cycle-share").addEventListener("change", () => {
  updateProfileSettings().catch((error) => window.alert(error.message));
});

document.getElementById("cycle-share-toggle").addEventListener("change", (event) => {
  document.getElementById("settings-cycle-share").checked = event.target.checked;
  updateProfileSettings().catch((error) => window.alert(error.message));
});

bootstrap();
