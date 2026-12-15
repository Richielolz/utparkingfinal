"use strict";

/* =========================================================
 * 臺北市立大學｜臨時停車申請 script.js
 *
 * 功能：
 *  1. 三步驟切換（填寫 → 確認 → 完成）
 *  2. 車輛名單新增／刪除（最少 1 輛、最多 10 輛）
 *  3. 欄位驗證（離開欄位時檢查，修正時即時消除錯誤）
 *  4. 車號自動轉大寫、全形轉半形；手機只留數字；重複車號檢查
 *  5. 活動日期自動顯示星期，並計算是否已不足 2 個工作天
 *  6. 草稿自動儲存到 localStorage，重新整理也不會不見
 *  7. 送出後產生申請編號，可查看內容或列印成紙本格式
 *  8. 右上角「申請審核」：管理員登入後可同意／不同意申請（前端展示）
 * ========================================================= */

/* ---------- 設定 ---------- */
const CONFIG = {
  maxVehicles: 10,
  minLeadWorkdays: 2,
  draftKey: "utaipei-parking-draft-v1",
  historyKey: "utaipei-parking-history-v1",
  reviewsKey: "utaipei-parking-reviews-v1",
  adminSessionKey: "utaipei-parking-admin",
  // 國定假日（格式 YYYY-MM-DD），週六日已自動排除。
  // 請依人事行政總處公告的辦公日曆表補上，例如 "2027-01-01"。
  holidays: [],
};

const WEEKDAY_NAMES = ["日", "一", "二", "三", "四", "五", "六"];
const PLATE_PATTERN = /^(?=.*\d)[A-Z0-9]{2,4}-[A-Z0-9]{2,4}$/;
const PHONE_PATTERN = /^09\d{8}$/;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

const REQUIRED_MESSAGES = {
  department: "請填寫申請單位",
  applicant: "請填寫申請人姓名",
  email: "請填寫 Email",
  "event-name": "請填寫活動名稱",
  "event-date": "請選擇活動日期",
  "enter-time": "請選擇進入時間",
  "leave-time": "請選擇離開時間",
};

/* ---------- 小工具 ---------- */
const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

/** localStorage 包一層 try/catch：無痕模式或被封鎖時也不會讓整頁壞掉 */
const storage = {
  get(key) {
    try {
      return JSON.parse(localStorage.getItem(key));
    } catch {
      return null;
    }
  },
  set(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch {
      return false;
    }
  },
  remove(key) {
    try {
      localStorage.removeItem(key);
    } catch {
      /* 忽略 */
    }
  },
};

/* ---------- DOM ---------- */
const form = $("#parking-form");
const vehicleList = $("#vehicle-list");
const vehicleTemplate = $("#vehicle-template");
const addVehicleButton = $("#add-vehicle");
const vehicleCountLabel = $("#vehicle-count");
const formStatus = $("#form-status");
const draftStatus = $("#draft-status");
const clearDraftButton = $("#clear-draft");
const reviewButton = $("#review-button");
const backButton = $("#back-button");
const submitButton = $("#submit-button");
const backToResultButton = $("#back-to-result-button");

const fields = {
  department: $("#department"),
  applicant: $("#applicant"),
  email: $("#email"),
  applicationDate: $("#application-date"),
  eventName: $("#event-name"),
  eventDate: $("#event-date"),
  enterTime: $("#enter-time"),
  leaveTime: $("#leave-time"),
  remark: $("#remark"),
  agree: $("#agree"),
};

const screens = {
  form: $("#form-screen"),
  review: $("#review-screen"),
  success: $("#success-screen"),
  login: $("#login-screen"),
  admin: $("#admin-screen"),
};
const APPLICANT_SCREENS = ["form", "review", "success"];

const DEFAULT_FORM_STATUS = formStatus.textContent;
const SUBMIT_LABEL = submitButton.textContent;

/* ---------- 狀態 ---------- */
let vehicleUid = 0; // 讓每張車輛卡片的 id 不重複
let submission = null; // 送出後鎖定的資料
let draftTimer = null;
let isRestoring = false;
let lastApplicantScreen = "form"; // 從審核頁回來時要回到哪個畫面

/* =========================================================
 * 日期
 * ========================================================= */
const pad = (n) => String(n).padStart(2, "0");

function toISODate(date) {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function parseISODate(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(y, m - 1, d);
}

function todayISO() {
  return toISODate(new Date());
}

function weekdayName(iso) {
  return `星期${WEEKDAY_NAMES[parseISODate(iso).getDay()]}`;
}

function isWorkday(date) {
  const day = date.getDay();
  return day !== 0 && day !== 6 && !CONFIG.holidays.includes(toISODate(date));
}

/** 從 fromISO（含）到 toISO（不含）之間有幾個工作天。例：週一申請週三的活動 = 2 天 */
function countWorkdaysBetween(fromISO, toISO) {
  const end = parseISODate(toISO);
  const cursor = parseISODate(fromISO);
  let count = 0;
  while (cursor < end && count <= CONFIG.minLeadWorkdays) {
    if (isWorkday(cursor)) count += 1;
    cursor.setDate(cursor.getDate() + 1);
  }
  return count;
}

function countLeadWorkdays(eventISO) {
  return countWorkdaysBetween(todayISO(), eventISO);
}

function addDays(iso, days) {
  const date = parseISODate(iso);
  date.setDate(date.getDate() + days);
  return toISODate(date);
}

function isTooLate(eventISO) {
  return Boolean(eventISO) && eventISO >= todayISO() && countLeadWorkdays(eventISO) < CONFIG.minLeadWorkdays;
}

/** 2026/12/17（星期四） */
function formatDate(iso) {
  if (!iso) return "";
  return `${iso.replaceAll("-", "/")}（${weekdayName(iso)}）`;
}

/** 民國格式：115 年 12 月 17 日（星期四） */
function formatRocDate(iso, withWeekday = false) {
  if (!iso) return "";
  const d = parseISODate(iso);
  const text = `${d.getFullYear() - 1911} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return withWeekday ? `${text}（${weekdayName(iso)}）` : text;
}

function formatDateTime(value) {
  const d = new Date(value);
  return `${toISODate(d).replaceAll("-", "/")} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatClock(value) {
  const d = new Date(value);
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function formatTimeRange(start, end) {
  return start && end ? `${start} – ${end}` : "";
}

/* =========================================================
 * 文字整理
 * ========================================================= */
function toHalfWidth(text) {
  return text
    .replace(/[！-～]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/　/g, " ");
}

/** 車號：全形轉半形、轉大寫、去空白，各種破折號統一成 "-" */
function normalizePlate(text) {
  return toHalfWidth(text)
    .toUpperCase()
    .replace(/[\s_]/g, "")
    .replace(/[‐‑‒–—―−ー]/g, "-");
}

function normalizePhone(text) {
  return toHalfWidth(text).replace(/\D/g, "").slice(0, 10);
}

/** 改寫輸入框內容，同時保留游標位置（不然打字時游標會跳到最後） */
function rewriteInput(input, transform) {
  const { value } = input;
  const next = transform(value);
  if (next === value) return;
  const caretSource = input.selectionStart ?? value.length;
  const caret = transform(value.slice(0, caretSource)).length;
  input.value = next;
  try {
    input.setSelectionRange(caret, caret);
  } catch {
    /* 某些 input type 不支援 */
  }
}

/* =========================================================
 * 車輛名單
 * ========================================================= */
function vehicleCards() {
  return $$(".vehicle-card", vehicleList);
}

function plateInputs() {
  return $$(".vehicle-plate", vehicleList);
}

function createVehicleCard(data = {}) {
  const fragment = vehicleTemplate.content.cloneNode(true);
  const card = $(".vehicle-card", fragment);
  const uid = ++vehicleUid;

  [
    ["plate", ".vehicle-plate"],
    ["name", ".vehicle-name"],
    ["phone", ".vehicle-phone"],
  ].forEach(([key, selector]) => {
    const input = $(selector, card);
    const field = input.closest(".field");
    const error = $(".field-error", field);

    input.id = `vehicle-${uid}-${key}`;
    error.id = `${input.id}-error`;
    $("label", field).htmlFor = input.id;
    input.setAttribute("aria-describedby", error.id);
    input.value = typeof data[key] === "string" ? data[key] : "";
  });

  $(".remove-vehicle-button", card).addEventListener("click", () => removeVehicle(card));
  return card;
}

function addVehicle(data, { focus = false } = {}) {
  if (vehicleCards().length >= CONFIG.maxVehicles) return;
  const card = createVehicleCard(data);
  vehicleList.append(card);
  refreshVehicles();
  if (focus) $(".vehicle-plate", card).focus();
}

function removeVehicle(card) {
  const cards = vehicleCards();
  if (cards.length <= 1) return;

  const index = cards.indexOf(card);
  card.remove();
  refreshVehicles();
  revalidateTouchedPlates(); // 刪掉的可能正好是重複的那筆

  // 焦點移到下一張卡片，鍵盤使用者才不會迷路
  const remaining = vehicleCards();
  $(".vehicle-plate", remaining[Math.min(index, remaining.length - 1)]).focus();
  scheduleDraftSave();
}

function refreshVehicles() {
  const cards = vehicleCards();
  cards.forEach((card, i) => {
    $("h3", card).textContent = `車輛 ${i + 1}`;
    const removeButton = $(".remove-vehicle-button", card);
    removeButton.disabled = cards.length === 1;
    removeButton.setAttribute("aria-label", `刪除車輛 ${i + 1}`);
  });

  vehicleCountLabel.textContent = `${cards.length} 輛`;

  const isFull = cards.length >= CONFIG.maxVehicles;
  addVehicleButton.disabled = isFull;
  addVehicleButton.textContent = isFull ? `已達上限 ${CONFIG.maxVehicles} 輛` : "＋ 新增一筆車輛";
}

/* =========================================================
 * 驗證
 * ========================================================= */
function getErrorElement(input) {
  return (
    (input.id && document.querySelector(`[data-error-for="${input.id}"]`)) ||
    input.closest(".field")?.querySelector(".field-error")
  );
}

function isDuplicatePlate(input) {
  const value = input.value.trim();
  return plateInputs().some((other) => other !== input && other.value.trim() === value);
}

/** 回傳錯誤訊息；沒有錯誤就回傳空字串 */
function getErrorMessage(input) {
  if (input === fields.agree) {
    return input.checked ? "" : "請勾選同意注意事項";
  }

  const value = input.value.trim();

  if (input.classList.contains("vehicle-plate")) {
    if (!value) return "請填寫車號";
    if (!PLATE_PATTERN.test(value)) return "格式為英數字中間加「-」，例如 ABC-1234";
    if (isDuplicatePlate(input)) return "這個車號重複了";
    return "";
  }

  if (input.classList.contains("vehicle-name")) {
    return value ? "" : "請填寫車輛聯絡人姓名";
  }

  if (input.classList.contains("vehicle-phone")) {
    if (!value) return "請填寫手機號碼";
    return PHONE_PATTERN.test(value) ? "" : "請輸入 09 開頭的 10 位數字";
  }

  if (!value) return REQUIRED_MESSAGES[input.id] ?? "此欄位必填";

  switch (input.id) {
    case "email":
      return EMAIL_PATTERN.test(value) ? "" : "Email 格式不正確，例如 name@example.com";
    case "event-date":
      return value < todayISO() ? "活動日期不能早於今天" : "";
    case "leave-time":
      return fields.enterTime.value && value <= fields.enterTime.value ? "離開時間需晚於進入時間" : "";
    default:
      return "";
  }
}

function showError(input, message) {
  const error = getErrorElement(input);
  if (error) error.textContent = message;

  input.classList.toggle("is-invalid", Boolean(message));
  input.setAttribute("aria-invalid", message ? "true" : "false");

  if (input === fields.agree) {
    input.closest(".agree-option").classList.toggle("is-invalid", Boolean(message));
  }
}

function validateInput(input) {
  const message = getErrorMessage(input);
  showError(input, message);
  return !message;
}

function revalidateTouchedPlates(except) {
  plateInputs().forEach((input) => {
    if (input !== except && input.dataset.touched) validateInput(input);
  });
}

/** 檢查全部必填欄位，回傳第一個錯誤欄位與錯誤數量 */
function validateAll() {
  let first = null;
  let count = 0;

  $$("input[required]", form).forEach((input) => {
    input.dataset.touched = "true";
    if (!validateInput(input)) {
      count += 1;
      first ??= input;
    }
  });

  return { first, count };
}

function clearAllErrors() {
  $$(".field-error", form).forEach((el) => (el.textContent = ""));
  $$("input", form).forEach((input) => {
    input.classList.remove("is-invalid");
    input.removeAttribute("aria-invalid");
    delete input.dataset.touched;
  });
  $(".agree-option").classList.remove("is-invalid");
}

function setFormStatus(message, isError = false) {
  formStatus.textContent = message;
  formStatus.classList.toggle("is-error", isError);
}

/* =========================================================
 * 活動日期提示、備註字數
 * ========================================================= */
function updateEventDateInfo() {
  const iso = fields.eventDate.value;
  const help = $("#event-date-help");
  const warning = $("#event-date-warning");

  if (!iso) {
    help.textContent = `需於活動 ${CONFIG.minLeadWorkdays} 個工作天前提出（扣除例假日）。`;
    warning.hidden = true;
    return;
  }

  if (iso < todayISO()) {
    help.textContent = weekdayName(iso);
    warning.hidden = true;
    return;
  }

  const lead = countLeadWorkdays(iso);
  help.textContent =
    lead >= CONFIG.minLeadWorkdays
      ? `${weekdayName(iso)}・符合申請期限`
      : `${weekdayName(iso)}・距今只剩 ${lead} 個工作天`;

  warning.hidden = !isTooLate(iso);
  warning.textContent = `距活動不足 ${CONFIG.minLeadWorkdays} 個工作天。仍可送出，但可能來不及建檔，建議盡早聯繫總務處事務組。`;
}

function updateRemarkCount() {
  $("#remark-count").textContent = fields.remark.value.length;
}

/* =========================================================
 * 收集資料、草稿
 * ========================================================= */
function collectData() {
  return {
    department: fields.department.value.trim(),
    applicant: fields.applicant.value.trim(),
    email: fields.email.value.trim(),
    applicationDate: fields.applicationDate.value,
    eventName: fields.eventName.value.trim(),
    eventDate: fields.eventDate.value,
    enterTime: fields.enterTime.value,
    leaveTime: fields.leaveTime.value,
    campus: form.elements.campus.value,
    remark: fields.remark.value.trim(),
    agree: fields.agree.checked,
    vehicles: vehicleCards().map((card) => ({
      plate: $(".vehicle-plate", card).value.trim(),
      name: $(".vehicle-name", card).value.trim(),
      phone: $(".vehicle-phone", card).value.trim(),
    })),
  };
}

function scheduleDraftSave() {
  if (isRestoring || submission) return;
  clearTimeout(draftTimer);
  draftTimer = setTimeout(saveDraft, 400);
}

function saveDraft() {
  const draft = { ...collectData(), savedAt: Date.now() };
  if (storage.set(CONFIG.draftKey, draft)) {
    draftStatus.textContent = `草稿已自動儲存（${formatClock(draft.savedAt)}）`;
    clearDraftButton.hidden = false;
  }
}

const TEXT_FIELD_KEYS = ["department", "applicant", "email", "eventName", "eventDate", "enterTime", "leaveTime", "remark"];

function restoreDraft() {
  const draft = storage.get(CONFIG.draftKey);
  if (!draft || typeof draft !== "object") return false;

  isRestoring = true;

  TEXT_FIELD_KEYS.forEach((key) => {
    if (typeof draft[key] === "string") fields[key].value = draft[key];
  });
  fields.agree.checked = Boolean(draft.agree);

  const campusRadio = $$('input[name="campus"]', form).find((radio) => radio.value === draft.campus);
  if (campusRadio) campusRadio.checked = true;

  const vehicles = Array.isArray(draft.vehicles) && draft.vehicles.length ? draft.vehicles : [{}];
  vehicles.slice(0, CONFIG.maxVehicles).forEach((vehicle) => addVehicle(vehicle ?? {}));

  isRestoring = false;

  draftStatus.textContent = draft.savedAt
    ? `已還原上次未送出的草稿（${formatDateTime(draft.savedAt)}）`
    : "已還原上次未送出的草稿";
  clearDraftButton.hidden = false;
  return true;
}

function setApplicationDate() {
  fields.applicationDate.value = todayISO();
}

/** 清空表單；keepApplicant = true 時保留申請單位、申請人、Email */
function resetForm({ keepApplicant = false } = {}) {
  const kept = keepApplicant
    ? {
        department: fields.department.value,
        applicant: fields.applicant.value,
        email: fields.email.value,
      }
    : {};

  form.reset();
  vehicleList.replaceChildren();
  clearAllErrors();

  Object.entries(kept).forEach(([key, value]) => (fields[key].value = value));
  setApplicationDate();
  addVehicle();
  updateEventDateInfo();
  updateRemarkCount();
  setFormStatus(DEFAULT_FORM_STATUS);
}

/* =========================================================
 * 畫面切換
 * ========================================================= */
function showScreen(name) {
  Object.entries(screens).forEach(([key, screen]) => {
    const active = key === name;
    screen.hidden = !active;
    screen.classList.toggle("is-active", active);
  });

  // 右上角按鈕：在審核區時變成「回到申請表」
  const inAdminArea = !APPLICANT_SCREENS.includes(name);
  if (!inAdminArea) lastApplicantScreen = name;
  adminEntryButton.textContent = inAdminArea ? "← 回到申請表" : "申請審核";

  window.scrollTo({ top: 0, behavior: "instant" });

  // 讓螢幕閱讀器知道換頁了
  const heading = $("h1", screens[name]);
  heading.setAttribute("tabindex", "-1");
  heading.focus({ preventScroll: true });
}

/* =========================================================
 * 確認頁
 * ========================================================= */
function setText(id, text) {
  document.getElementById(id).textContent = text || "—";
}

function buildReviewVehicle(vehicle, index) {
  const dl = document.createElement("dl");
  dl.className = "review-vehicle";
  dl.setAttribute("aria-label", `車輛 ${index + 1}`);

  [
    ["車號", vehicle.plate],
    ["姓名", vehicle.name],
    ["手機", vehicle.phone],
  ].forEach(([term, value]) => {
    const row = document.createElement("div");
    const dt = document.createElement("dt");
    const dd = document.createElement("dd");
    dt.textContent = term;
    dd.textContent = value || "—";
    row.append(dt, dd);
    dl.append(row);
  });

  return dl;
}

function renderReview(data, { locked }) {
  setText("review-department", data.department);
  setText("review-applicant", data.applicant);
  setText("review-email", data.email);
  setText("review-application-date", formatDate(data.applicationDate));
  setText("review-event-name", data.eventName);
  setText("review-event-date", formatDate(data.eventDate));
  setText("review-time", formatTimeRange(data.enterTime, data.leaveTime));
  setText("review-campus", data.campus);
  setText("review-remark", data.remark);

  $("#review-vehicle-count").textContent = `共 ${data.vehicles.length} 輛`;
  $("#review-vehicle-list").replaceChildren(...data.vehicles.map(buildReviewVehicle));

  $("#review-deadline-warning").hidden = locked || !isTooLate(data.eventDate);

  // 已送出（鎖定）時，只能看不能改
  $("#review-title").textContent = locked ? "本次申請內容" : "確認申請內容";
  $("#review-subtitle").textContent = locked
    ? "以下為已送出的資料，僅供查看。"
    : "送出前，請再次確認活動日期、校區與車號。";
  $("#lock-note").textContent = locked
    ? `申請編號 ${data.id}，已於 ${formatDateTime(data.submittedAt)} 送出並鎖定。如需更改，請聯繫總務處事務組。`
    : "送出後資料將鎖定。若有錯誤，請先返回修改。";

  backButton.hidden = locked;
  submitButton.hidden = locked;
  backToResultButton.hidden = !locked;
  $("#review-actions").classList.toggle("is-locked", locked);

  $$(".step", screens.review).forEach((step, i) => {
    step.classList.toggle("is-current", i === (locked ? 2 : 1));
  });
}

/* =========================================================
 * 送出、結果頁、列印
 * ========================================================= */
function generateApplicationId(date) {
  const ymd = toISODate(date).replaceAll("-", "");
  const random = String(Math.floor(Math.random() * 10000)).padStart(4, "0");
  return `TP-${ymd}-${random}`;
}

function renderSuccess(data) {
  setText("success-id", data.id);
  setText("success-campus", data.campus);
  setText("success-vehicle-count", `${data.vehicles.length} 輛`);
}

function fillPrintSheet(data) {
  const sheet = $("#print-sheet");
  const campusNames = $$('input[name="campus"]', form).map((radio) => radio.value);
  const values = {
    id: data.id ?? "（尚未送出）",
    department: data.department,
    applicant: data.applicant,
    email: data.email,
    applicationDate: formatRocDate(data.applicationDate),
    campus: campusNames.map((name) => `${name === data.campus ? "■" : "□"} ${name}`).join("　　"),
    eventDate: formatRocDate(data.eventDate, true),
    eventName: data.eventName,
    remark: data.remark,
    printedAt: formatDateTime(new Date()),
  };

  $$("[data-print]", sheet).forEach((el) => {
    el.textContent = values[el.dataset.print] ?? "";
  });

  // 和紙本一樣至少留 6 列
  const tbody = $("#print-vehicle-rows");
  const rowCount = Math.max(6, data.vehicles.length);
  const timeRange = formatTimeRange(data.enterTime, data.leaveTime);
  tbody.replaceChildren();

  for (let i = 0; i < rowCount; i += 1) {
    const vehicle = data.vehicles[i];
    const tr = document.createElement("tr");
    [
      String(i + 1),
      vehicle?.plate ?? "",
      vehicle ? `${vehicle.name}（${vehicle.phone}）` : "",
      vehicle ? timeRange : "",
    ].forEach((text) => {
      const td = document.createElement("td");
      td.textContent = text;
      tr.append(td);
    });
    tbody.append(tr);
  }
}

function submitApplication() {
  if (submitButton.disabled) return;

  const data = collectData();
  submitButton.disabled = true;
  backButton.disabled = true;
  submitButton.textContent = "送出中…";

  // 這裡用 setTimeout 模擬送到伺服器；之後若有後端，改成 fetch() 即可
  setTimeout(() => {
    const now = new Date();
    submission = { ...data, id: generateApplicationId(now), submittedAt: now.toISOString() };

    const history = storage.get(CONFIG.historyKey);
    storage.set(CONFIG.historyKey, [...(Array.isArray(history) ? history : []), submission].slice(-20));
    storage.remove(CONFIG.draftKey);
    clearTimeout(draftTimer);

    renderSuccess(submission);
    fillPrintSheet(submission);

    submitButton.disabled = false;
    backButton.disabled = false;
    submitButton.textContent = SUBMIT_LABEL;
    draftStatus.textContent = "";
    clearDraftButton.hidden = true;

    showScreen("success");
  }, 700);
}

/* =========================================================
 * 申請審核（前端展示）
 * 沒有後端：測試資料寫在程式裡，審核結果存在 localStorage。
 * ========================================================= */
const ADMIN_ACCOUNT = { username: "admin", password: "utaipei2026" }; // 僅供展示，正式系統必須由伺服器驗證
const STATUS_LABELS = { pending: "待審核", approved: "已核准", rejected: "未核准" };

const adminEntryButton = $("#admin-entry");
const adminList = $("#admin-list");
const adminStatus = $("#admin-status");
const loginForm = $("#login-form");
const loginError = $("#login-error");

let adminFilter = "all";

const adminSession = {
  get() {
    try {
      return sessionStorage.getItem(CONFIG.adminSessionKey) === "1";
    } catch {
      return false;
    }
  },
  set(loggedIn) {
    try {
      if (loggedIn) sessionStorage.setItem(CONFIG.adminSessionKey, "1");
      else sessionStorage.removeItem(CONFIG.adminSessionKey);
    } catch {
      /* 忽略 */
    }
  },
};

let isAdmin = adminSession.get();

/** 建立 DOM 的小工具：el("p", { className: "x", text: "內容" }, 子元素...) */
function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  Object.entries(props).forEach(([key, value]) => {
    if (value == null || value === false) return;
    if (key === "className") node.className = value;
    else if (key === "text") node.textContent = value;
    else if (key.startsWith("on")) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? "" : String(value));
  });
  node.append(...children.flat().filter((child) => child != null && child !== false && child !== ""));
  return node;
}

/** 三筆測試資料。日期以「今天」往前後推算，哪天 demo 都不會過期 */
function buildDemoApplications() {
  const today = todayISO();
  const make = ({ appliedOffset, eventOffset, time, serial, ...data }) => {
    const applicationDate = addDays(today, appliedOffset);
    return {
      id: `TP-${applicationDate.replaceAll("-", "")}-${serial}`,
      applicationDate,
      eventDate: addDays(today, eventOffset),
      submittedAt: `${applicationDate}T${time}:00`,
      agree: true,
      isDemo: true,
      ...data,
    };
  };

  return [
    make({
      appliedOffset: -1,
      eventOffset: 8,
      time: "10:15",
      serial: "0001",
      department: "資訊科學系",
      applicant: "王小明",
      email: "cs.office@example.com",
      eventName: "校際交流研討會",
      enterTime: "08:30",
      leaveTime: "17:30",
      campus: "博愛校區",
      remark: "貴賓約 9:00 抵達，需停靠行政大樓旁。",
      vehicles: [
        { plate: "ABC-1234", name: "顧北辰", phone: "0912345678" },
        { plate: "RAB-5678", name: "林美麗", phone: "0987654321" },
      ],
    }),
    make({
      appliedOffset: -2,
      eventOffset: 12,
      time: "14:40",
      serial: "0002",
      department: "體育學系",
      applicant: "曾國城",
      email: "pe.office@example.com",
      eventName: "大專校院田徑邀請賽",
      enterTime: "07:00",
      leaveTime: "18:00",
      campus: "天母校區",
      remark: "",
      vehicles: [
        { plate: "BXY-3021", name: "張雪峰", phone: "0921000111" },
        { plate: "6688-QK", name: "黃奶龍", phone: "0933222444" },
        { plate: "KLM-7720", name: "滅建國", phone: "0955666777" },
      ],
    }),
    make({
      appliedOffset: 0,
      eventOffset: 1,
      time: "08:05",
      serial: "0003",
      department: "音樂學系",
      applicant: "家豪",
      email: "music.office@example.com",
      eventName: "年度畢業音樂會",
      enterTime: "13:00",
      leaveTime: "22:00",
      campus: "博愛校區",
      remark: "演出樂器需卸貨，臨時提出申請，敬請協助。",
      vehicles: [{ plate: "TRK-0518", name: "羅成員", phone: "0910888999" }],
    }),
  ];
}

function getReviews() {
  const reviews = storage.get(CONFIG.reviewsKey);
  return reviews && typeof reviews === "object" ? reviews : {};
}

function setReview(id, review) {
  const reviews = getReviews();
  if (review) reviews[id] = review;
  else delete reviews[id];
  storage.set(CONFIG.reviewsKey, reviews);
}

/** 測試資料 + 本瀏覽器送出的申請，最新的排最前面 */
function getAllApplications() {
  const history = storage.get(CONFIG.historyKey);
  const submitted = Array.isArray(history)
    ? history.filter((item) => item && item.id && Array.isArray(item.vehicles))
    : [];
  const reviews = getReviews();

  return [...submitted, ...buildDemoApplications()]
    .map((app) => {
      const review = reviews[app.id];
      return { ...app, review: review && STATUS_LABELS[review.status] ? review : { status: "pending" } };
    })
    .sort((a, b) => new Date(b.submittedAt) - new Date(a.submittedAt));
}

function infoItem(term, value) {
  return el("div", {}, el("dt", { text: term }), el("dd", { text: value || "—" }));
}

function buildVehicleTable(vehicles) {
  return el(
    "div",
    { className: "admin-vehicles" },
    el(
      "table",
      {},
      el("caption", { text: `車輛名單（${vehicles.length} 輛）` }),
      el("thead", {}, el("tr", {}, ["車號", "姓名", "手機"].map((title) => el("th", { scope: "col", text: title })))),
      el(
        "tbody",
        {},
        vehicles.map((v) => el("tr", {}, el("td", { text: v.plate }), el("td", { text: v.name }), el("td", { text: v.phone })))
      )
    )
  );
}

function buildAdminActions(app) {
  const wrap = el("div", { className: "admin-actions" });
  const { status, reason, decidedAt } = app.review;

  if (status === "pending") {
    wrap.append(
      el(
        "button",
        {
          className: "button button-reject",
          type: "button",
          "aria-label": `不同意：${app.eventName}`,
          onclick: () => openRejectForm(app, wrap),
        },
        "不同意"
      ),
      el(
        "button",
        {
          className: "button button-approve",
          type: "button",
          "aria-label": `同意：${app.eventName}`,
          onclick: () => decide(app, "approved"),
        },
        "同意"
      )
    );
  } else {
    wrap.append(
      el(
        "p",
        { className: "admin-decision" },
        el("strong", { text: STATUS_LABELS[status] }),
        decidedAt ? `・${formatDateTime(decidedAt)}` : "",
        reason ? `・原因：${reason}` : ""
      ),
      el(
        "button",
        { className: "button button-secondary", type: "button", onclick: () => undoDecision(app) },
        "撤銷決定"
      )
    );
  }

  return wrap;
}

function openRejectForm(app, wrap) {
  const fieldId = `reject-${app.id}`;
  const errorId = `${fieldId}-error`;
  const textarea = el("textarea", {
    id: fieldId,
    rows: 3,
    maxlength: 100,
    placeholder: "例如：當日停車位已滿，請改申請天母校區",
    "aria-describedby": errorId,
  });
  const error = el("p", { className: "field-error", id: errorId });

  const confirmReject = () => {
    const reason = textarea.value.trim();
    if (!reason) {
      error.textContent = "請填寫不同意的原因";
      textarea.classList.add("is-invalid");
      textarea.focus();
      return;
    }
    decide(app, "rejected", reason);
  };

  wrap.replaceChildren(
    el(
      "div",
      { className: "field reject-form" },
      el("label", { for: fieldId, text: "不同意的原因" }),
      textarea,
      error,
      el(
        "div",
        { className: "reject-form-actions" },
        el(
          "button",
          {
            className: "button button-secondary",
            type: "button",
            onclick: () => {
              renderAdmin();
              focusCard(app.id);
            },
          },
          "取消"
        ),
        el("button", { className: "button button-reject", type: "button", onclick: confirmReject }, "確認不同意")
      )
    )
  );
  textarea.focus();
}

function buildAdminCard(app) {
  const { status } = app.review;
  const titleId = `admin-${app.id}-title`;
  const lead = countWorkdaysBetween(app.applicationDate, app.eventDate);

  return el(
    "article",
    { className: "admin-card", "data-status": status, "data-id": app.id, "aria-labelledby": titleId },
    el(
      "div",
      { className: "admin-card-head" },
      el(
        "div",
        {},
        el("p", { className: "admin-id", text: app.id }),
        el("h2", { id: titleId, text: app.eventName || "（未填活動名稱）" }),
        el("p", { className: "admin-meta", text: `${app.department}・${app.applicant}・${app.email}` })
      ),
      el("span", { className: `status-badge status-${status}`, text: STATUS_LABELS[status] })
    ),
    el(
      "div",
      { className: "admin-tags" },
      el("span", { className: "admin-tag", text: app.isDemo ? "測試資料" : "本機送出" }),
      lead < CONFIG.minLeadWorkdays &&
        el("span", { className: "admin-tag is-warning", text: `申請時距活動僅 ${lead} 個工作天` })
    ),
    el(
      "dl",
      { className: "admin-info" },
      infoItem("活動日期", formatDate(app.eventDate)),
      infoItem("進出時間", formatTimeRange(app.enterTime, app.leaveTime)),
      infoItem("停車校區", app.campus),
      infoItem("申請時間", formatDateTime(app.submittedAt))
    ),
    buildVehicleTable(app.vehicles),
    app.remark && el("dl", { className: "admin-remark" }, infoItem("備註", app.remark)),
    buildAdminActions(app)
  );
}

function renderAdmin() {
  const apps = getAllApplications();
  const counts = { all: apps.length, pending: 0, approved: 0, rejected: 0 };
  apps.forEach((app) => (counts[app.review.status] += 1));

  $$("[data-count]", screens.admin).forEach((span) => (span.textContent = counts[span.dataset.count]));
  $$(".filter-button", screens.admin).forEach((button) =>
    button.setAttribute("aria-pressed", String(button.dataset.filter === adminFilter))
  );

  const visible = adminFilter === "all" ? apps : apps.filter((app) => app.review.status === adminFilter);
  adminList.replaceChildren(
    ...(visible.length
      ? visible.map(buildAdminCard)
      : [el("p", { className: "admin-empty", text: "這個分類目前沒有申請。" })])
  );
}

/** 審核後把焦點放回同一張卡片；卡片被篩掉的話就放回篩選按鈕 */
function focusCard(id) {
  const card = $$(".admin-card", adminList).find((item) => item.dataset.id === id);
  const target = card ? $(".admin-actions button", card) : $('.filter-button[aria-pressed="true"]', screens.admin);
  target?.focus();
}

function decide(app, status, reason = "") {
  setReview(app.id, { status, reason, decidedAt: new Date().toISOString() });
  renderAdmin();
  adminStatus.textContent = `${app.id}「${app.eventName}」已標記為${STATUS_LABELS[status]}。`;
  focusCard(app.id);
}

function undoDecision(app) {
  setReview(app.id, null);
  renderAdmin();
  adminStatus.textContent = `已撤銷 ${app.id} 的審核結果，改回待審核。`;
  focusCard(app.id);
}

function openAdmin() {
  adminStatus.textContent = "";
  renderAdmin();
  showScreen("admin");
}

function openLogin() {
  loginForm.reset();
  loginError.textContent = "";
  showScreen("login");
  $("#login-username").focus();
}

/* =========================================================
 * 事件
 * ========================================================= */
function isValidatable(el) {
  return el instanceof HTMLInputElement && el.required;
}

form.addEventListener("input", (event) => {
  const target = event.target;

  if (!event.isComposing) {
    if (target.classList.contains("vehicle-plate")) rewriteInput(target, normalizePlate);
    if (target.classList.contains("vehicle-phone")) rewriteInput(target, normalizePhone);
  }

  if (target === fields.eventDate) updateEventDateInfo();
  if (target === fields.remark) updateRemarkCount();

  // 已經檢查過的欄位，修改時即時更新錯誤訊息
  if (isValidatable(target) && target.dataset.touched) validateInput(target);
  if (target === fields.enterTime && fields.leaveTime.dataset.touched) validateInput(fields.leaveTime);
  if (target.classList.contains("vehicle-plate")) revalidateTouchedPlates(target);

  scheduleDraftSave();
});

// 離開欄位時才檢查，避免還沒打完就一直跳紅字
form.addEventListener("focusout", (event) => {
  const target = event.target;
  if (!isValidatable(target) || target.type === "checkbox") return;
  if (!target.value && !target.dataset.touched) return;

  target.dataset.touched = "true";
  validateInput(target);
  if (target.classList.contains("vehicle-plate")) revalidateTouchedPlates(target);
});

form.addEventListener("change", (event) => {
  const target = event.target;
  if (target === fields.agree) {
    target.dataset.touched = "true";
    validateInput(target);
  }
  if (target === fields.eventDate) updateEventDateInfo();
  scheduleDraftSave();
});

// 在欄位裡按 Enter 時，當作按下「檢查並確認」
form.addEventListener("submit", (event) => {
  event.preventDefault();
  reviewButton.click();
});

addVehicleButton.addEventListener("click", () => {
  addVehicle({}, { focus: true });
  scheduleDraftSave();
});

clearDraftButton.addEventListener("click", () => {
  if (!window.confirm("確定要清除草稿並重新填寫嗎？")) return;
  storage.remove(CONFIG.draftKey);
  clearTimeout(draftTimer);
  resetForm();
  draftStatus.textContent = "草稿已清除";
  clearDraftButton.hidden = true;
  fields.department.focus();
});

reviewButton.addEventListener("click", () => {
  const { first, count } = validateAll();

  if (first) {
    setFormStatus(`還有 ${count} 個欄位需要修正，請檢查紅字標示處。`, true);
    first.focus({ preventScroll: true });
    first.scrollIntoView({ behavior: "smooth", block: "center" });
    return;
  }

  setFormStatus(DEFAULT_FORM_STATUS);
  renderReview(collectData(), { locked: false });
  showScreen("review");
});

backButton.addEventListener("click", () => showScreen("form"));
submitButton.addEventListener("click", submitApplication);

$("#view-submission-button").addEventListener("click", () => {
  if (!submission) return;
  renderReview(submission, { locked: true });
  showScreen("review");
});

backToResultButton.addEventListener("click", () => showScreen("success"));

$("#print-button").addEventListener("click", () => {
  if (submission) fillPrintSheet(submission);
  window.print();
});

$("#new-application-button").addEventListener("click", () => {
  submission = null;
  resetForm({ keepApplicant: true });
  draftStatus.textContent = "";
  showScreen("form");
});

/* ---------- 審核區事件 ---------- */
adminEntryButton.addEventListener("click", () => {
  const inAdminArea = !screens.login.hidden || !screens.admin.hidden;
  if (inAdminArea) showScreen(lastApplicantScreen);
  else if (isAdmin) openAdmin();
  else openLogin();
});

$(".brand").addEventListener("click", (event) => {
  event.preventDefault();
  showScreen(lastApplicantScreen);
});

loginForm.addEventListener("submit", (event) => {
  event.preventDefault();
  const username = $("#login-username").value.trim();
  const password = $("#login-password").value;

  if (username === ADMIN_ACCOUNT.username && password === ADMIN_ACCOUNT.password) {
    isAdmin = true;
    adminSession.set(true);
    openAdmin();
    return;
  }

  loginError.textContent = "帳號或密碼錯誤，請再試一次。";
  $("#login-password").value = "";
  $("#login-password").focus();
});

$("#logout-button").addEventListener("click", () => {
  isAdmin = false;
  adminSession.set(false);
  showScreen(lastApplicantScreen);
});

$$(".filter-button", screens.admin).forEach((button) =>
  button.addEventListener("click", () => {
    adminFilter = button.dataset.filter;
    adminStatus.textContent = "";
    renderAdmin();
  })
);

$("#reset-demo-button").addEventListener("click", () => {
  if (!window.confirm("確定要重設嗎？所有審核結果會清除，本機送出的申請也會一併移除。")) return;
  storage.remove(CONFIG.reviewsKey);
  storage.remove(CONFIG.historyKey);
  adminFilter = "all";
  renderAdmin();
  adminStatus.textContent = "已重設為三筆待審核的測試資料。";
});

// 使用者直接按 Ctrl+P 時，也印出目前的資料
window.addEventListener("beforeprint", () => fillPrintSheet(submission ?? collectData()));

/* =========================================================
 * 初始化
 * ========================================================= */
function linkFieldDescriptions() {
  // 把說明文字、錯誤訊息和輸入框連起來（aria-describedby），螢幕閱讀器才會唸出來
  $$("input[id], textarea[id]", form).forEach((input) => {
    const container = input.closest(".field") ?? input.closest(".agree-field");
    if (!container) return;

    const notes = $$(".field-help, .field-error, .field-warning", container);
    notes.forEach((note, i) => {
      if (!note.id) note.id = `${input.id}-note-${i + 1}`;
    });
    if (notes.length) input.setAttribute("aria-describedby", notes.map((note) => note.id).join(" "));
  });
}

function init() {
  linkFieldDescriptions();
  fields.eventDate.min = todayISO();
  setApplicationDate();

  if (!restoreDraft()) addVehicle();

  updateEventDateInfo();
  updateRemarkCount();
}

init();
