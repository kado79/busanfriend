/*
  Busan Friend 웹 질문·신청서 창 — 「Ask first / 먼저 물어보기」(index.html 의 dialog#survey-ask)·「Apply to stay / 신청하기」(dialog#survey-apply).

  - login.js 가 켜지는 주소(bf-back /api 가 있는 주소)에서만 동작한다. 그 밖의 주소에서는 window.bfAuth 가 없어
    아무것도 하지 않고, 질문·신청 링크(data-survey)는 원래 href(구글 폼)로 그대로 간다.
  - 링크를 누르면 bfAuth.ensureLogin 으로 로그인(처음이면 가입)을 마친 뒤 같은 페이지에서 창을 연다.
    이름(신청서는 이메일도) 칸이 비어 있으면 로그인한 계정 값으로 채운다.
  - 보내기: POST /api/web/data/survey/ask-first · /api/web/data/survey/apply-to-stay (bfAuth.authedFetch — 토큰이 만료됐으면 재발급 한 번)
    401 로 로그인이 지워졌으면(bfAuth.me() 가 null) 「다시 로그인」 + 로그인 창(입력은 그대로),
    로그인이 살아 있는 403(권한 없음·보안 장치 거절 — 토큰은 지우지 않는다) → 「허용되지 않았습니다」, 429 → 「잠시 뒤」,
    그 밖 → 「보내지 못했습니다」.
    서버 문구는 한국어라 손님 화면에는 쓰지 않고, 상태 코드별로 준비한 두 언어 문구를 보인다.
  - 창을 닫아도 입력(신청서는 현재 단계도)은 남는다. 보내기에 성공했을 때만 비운다.
  - 신청서 「하고 싶은 것」 선택지는 페이지 체험 카드(#together .card[data-photos])에서 만든다 — 값은 카드 키, 글은 카드 제목 두 언어.
    카드를 더하거나 빼면 bf-admin 의 체험 이름 표(ApplyToStay/activityLabels.ts)도 함께 고친다.
  - 머무는 기간(도착·출발일 포함 1~5일)·도착일(한국 시간 오늘 이후)·인원(1~2명)은 서버도 같은 규칙으로 다시 검사한다.
  - 손님이 적은 값은 value·textContent 로만 다룬다(innerHTML 을 쓰지 않는다).
*/
(() => {
  const A = window.bfAuth;
  if (!A) return; // 로그인이 꺼진 주소 → 링크가 구글 폼으로 그대로 간다

  const MAX_DAYS = 5; // 머무는 기간 상한(도착·출발일 포함)
  const $ = (id) => document.getElementById(id);
  const lang = () => (document.documentElement.dataset.lang === "ko" ? "ko" : "en");
  // 두 언어를 나란히 넣고 CSS 가 고르지 않은 쪽을 숨긴다(첫 화면과 같은 방식). 글은 textContent 로만 넣는다.
  const span = (l, text) => Object.assign(document.createElement("span"), { lang: l, textContent: text });
  const setBi = (el, msg) => el.replaceChildren(...(msg ? [span("en", msg[0]), span("ko", msg[1])] : []));

  // ── 문구 [영어, 한국어] ───────────────────────────────────────
  const T = {
    fill: ["Please fill this in.", "입력해 주세요."],
    choose: ["Please choose one.", "하나를 골라 주세요."],
    chooseAny: ["Please choose at least one.", "하나 이상 골라 주세요."],
    date: ["Please choose a date.", "날짜를 골라 주세요."],
    email: ["Please check your email address.", "이메일 주소를 확인해 주세요."],
    tick: ["Please tick this box.", "확인란에 체크해 주세요."],
    arrival: ["Arrival must be today or later.", "도착일은 오늘 이후여야 해요."],
    stay: ["Stays are 1–5 days.", "1–5일 머물 수 있어요."],
    check: ["Please check this.", "확인해 주세요."],
    checkAll: ["Please check your answers and try again.", "입력한 내용을 확인한 뒤 다시 보내 주세요."],
    dates: ["Please check your dates in step 2 (Your trip).", "2단계(여행 정보)에서 날짜를 확인해 주세요."],
    sending: ["Sending…", "보내는 중…"],
    relogin: ["Please log in again.", "다시 로그인해 주세요."],
    loggedIn: ["You're logged in again. Please press the button once more.", "다시 로그인했어요. 버튼을 한 번 더 눌러 주세요."],
    // 429 는 1분 안에 다시 보냄·하루 5건 넘음 두 경우 — 서버 문구(한국어)는 쓰지 않으므로 한 문구로 둘 다 안내
    wait: ["Please wait a moment and try again. If you have already sent several today, please try again tomorrow.", "잠시 뒤 다시 보내 주세요. 오늘 이미 여러 번 보냈다면 내일 다시 보내 주세요."],
    fail: ["Couldn't send. Please try again.", "보내지 못했습니다. 다시 시도해 주세요."],
    // 403 — 로그인은 살아 있는데 거절(권한 없음, 또는 서버 앞 보안 장치가 글 내용을 막음). 다시 로그인해도 같으므로 로그인 창을 열지 않는다
    forbidden: ["This request was not allowed. If your message has unusual symbols or links, please remove them and try again.",
      "이 요청은 허용되지 않았습니다. 글에 특수 기호나 링크가 있다면 빼고 다시 보내 주세요."],
  };
  const tooLong = (n) => [`Please use ${n} characters or fewer.`, `${n}자 이내로 적어 주세요.`];

  // ── 두 창 공통 ────────────────────────────────────────────────
  function showMsg(dlg, msg, isError = true) {
    const p = dlg.querySelector(".auth-msg");
    p.hidden = !msg;
    p.classList.toggle("error", !!msg && isError);
    setBi(p, msg);
  }
  const busy = (dlg, on) => dlg.classList.toggle("sv-busy", on);
  const isBusy = (dlg) => dlg.classList.contains("sv-busy");

  // 닫기 버튼·배경 누르기·Esc 로 닫는다. 보내는 중에는 닫지 않는다(결과를 못 보고 닫히지 않게).
  function wire(dlg) {
    const close = () => { if (!isBusy(dlg)) dlg.close(); };
    dlg.querySelector(".act-close").addEventListener("click", close);
    dlg.querySelector("[data-close]").addEventListener("click", close);
    dlg.addEventListener("cancel", (e) => { if (isBusy(dlg)) e.preventDefault(); });
    // 창 바깥(배경)을 눌렀다 뗐을 때만 닫는다 — login.js 와 같은 판정(창 안 빈 곳·글자 끌기로는 닫히지 않게)
    const outside = (e) => {
      const r = dlg.getBoundingClientRect();
      return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
    };
    let downOutside = false;
    dlg.addEventListener("pointerdown", (e) => { downOutside = outside(e); });
    dlg.addEventListener("click", (e) => { if (downOutside && outside(e)) close(); downOutside = false; });
  }

  // 칸 아래 빨간 오류 줄. field = [data-field] 요소, msg = [영, 한] 또는 null(지우기)
  function setErr(field, msg) {
    let p = field.querySelector(":scope > .sv-err");
    if (!p) {
      p = Object.assign(document.createElement("p"), { className: "sv-err" });
      field.append(p);
    }
    p.hidden = !msg;
    setBi(p, msg);
    field.classList.toggle("sv-invalid", !!msg);
    field.querySelectorAll("input, textarea, select").forEach((el) => {
      if (msg) el.setAttribute("aria-invalid", "true"); else el.removeAttribute("aria-invalid");
    });
  }

  // 칸 검사 — rules[칸 이름]() 가 문구를 돌려주면 그 칸 아래에 보인다. 숨긴 칸은 건너뛴다. 첫 번째 문제 칸을 돌려준다.
  function validate(fields, rules) {
    let first = null;
    for (const f of fields) {
      const rule = rules[f.dataset.field];
      const msg = !f.hidden && rule ? rule() : null;
      setErr(f, msg);
      if (msg && !first) first = f;
    }
    return first;
  }
  function focusField(f) {
    f.scrollIntoView({ block: "center" });
    const el = f.querySelector("input, textarea, select");
    if (el) el.focus({ preventScroll: true });
  }
  // 고치기 시작하면 그 칸의 오류 줄을 지운다
  function clearOnInput(form) {
    const clear = (e) => {
      const f = e.target.closest("[data-field]");
      if (f && f.classList.contains("sv-invalid")) setErr(f, null);
    };
    form.addEventListener("input", clear);
    form.addEventListener("change", clear);
  }
  function clearErrors(form) {
    form.querySelectorAll(".sv-invalid").forEach((f) => setErr(f, null));
  }

  // 검사 규칙 만들기
  const val = (el) => el.value.trim();
  const orNull = (el) => val(el) || null;
  const lenErr = (el, s) => (el.maxLength > 0 && s.length > el.maxLength ? tooLong(el.maxLength) : null);
  const need = (el) => () => { const s = val(el); return s ? lenErr(el, s) : T.fill; };
  const optional = (el) => () => lenErr(el, val(el));
  const pick = (els, name) => () => (els[name].value ? null : T.choose); // 라디오 묶음: 고른 값이 없으면 ""
  const tick = (el) => () => (el.checked ? null : T.tick);

  // 보내기 — 성공하면 null, 실패하면 에러를 돌려준다(보내는 동안 창을 흐리게 하고 닫지 못하게 한다)
  async function send(dlg, path, body) {
    busy(dlg, true);
    showMsg(dlg, T.sending, false);
    try {
      await A.authedFetch(path, { method: "POST", body });
      return null;
    } catch (e) {
      return e;
    } finally {
      busy(dlg, false);
    }
  }

  // 실패 안내 — 입력은 지우지 않는다
  async function handleError(e, kind, dlg, onBadRequest) {
    if ((e.status === 401 || e.status === 403) && !A.me()) {
      // 재발급까지 실패해 로그인이 지워진 상태 → 로그인 창을 이 창 위에 연다. 다시 로그인하면 입력 그대로 이 창으로 돌아온다.
      // 로그인이 살아 있는 403(권한 없음·방화벽 등)은 다시 로그인해도 같으니 아래 「허용되지 않았습니다」로 간다
      showMsg(dlg, T.relogin);
      const me = await A.ensureLogin(kind);
      if (me) showMsg(dlg, T.loggedIn, false);
    } else if (e.status === 403) {
      showMsg(dlg, T.forbidden);
    } else if (e.status === 429) {
      showMsg(dlg, T.wait);
    } else if (e.status === 400 && onBadRequest) {
      onBadRequest(e);
    } else {
      showMsg(dlg, T.fail);
    }
  }

  // ── 질문 창 ───────────────────────────────────────────────────
  const ask = $("survey-ask");
  const askForm = $("sv-ask-form");
  const askDone = ask.querySelector("[data-done]");
  const AF = askForm.elements;
  const askRules = {
    questionText: need(AF.questionText),
    replyContact: need(AF.replyContact),
    guestName: optional(AF.guestName),
    visitPlan: optional(AF.visitPlan),
  };

  function openAsk(me) {
    askForm.hidden = false;
    askDone.hidden = true;
    if (!AF.guestName.value && me.displayName) AF.guestName.value = me.displayName.slice(0, AF.guestName.maxLength);
    showMsg(ask, null);
    if (!ask.open) ask.showModal();
  }

  askForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (isBusy(ask)) return;
    const bad = validate(askForm.querySelectorAll("[data-field]"), askRules);
    if (bad) { focusField(bad); return; }
    const body = {
      questionText: val(AF.questionText),
      replyContact: val(AF.replyContact),
      guestName: orNull(AF.guestName),
      visitPlan: orNull(AF.visitPlan),
    };
    const err = await send(ask, "/web/data/survey/ask-first", body);
    if (err) { handleError(err, "ask", ask); return; }
    askForm.reset();
    clearErrors(askForm);
    askForm.hidden = true;
    askDone.hidden = false;
    showMsg(ask, null);
    askDone.querySelector("[data-close]").focus();
  });

  // ── 신청서 창 (3단계) ─────────────────────────────────────────
  const apply = $("survey-apply");
  const applyForm = $("sv-apply-form");
  const applyDone = apply.querySelector("[data-done]");
  const progress = $("sv-apply-progress");
  const box = $("sv-activities");
  const sendBtn = applyForm.querySelector('[data-act="send"]');
  const F = applyForm.elements;
  const steps = [...applyForm.querySelectorAll("fieldset[data-step]")];
  const fieldsOf = (s) => steps[s - 1].querySelectorAll("[data-field]");
  const STEP_NAMES = { 1: ["About you", "손님 정보"], 2: ["Your trip", "여행 정보"], 3: ["Before you send", "보내기 전 확인"] };
  const CHAT_NAMES = { WHATSAPP: ["WhatsApp", "WhatsApp"], INSTAGRAM: ["Instagram", "인스타그램"], TELEGRAM: ["Telegram", "텔레그램"], KAKAOTALK: ["KakaoTalk", "카카오톡"] };
  const CHAT_HELP = {
    WHATSAPP: ["Phone number with country code (e.g. +44 7700 900123)", "국가번호를 붙인 전화번호 (예: +44 7700 900123)"],
    INSTAGRAM: ["@username", "@아이디"],
    TELEGRAM: ["@username", "@아이디"],
    KAKAOTALK: ["KakaoTalk ID", "카카오톡 ID"],
  };
  const CHAT_HELP_ALL = [
    "WhatsApp: phone number with country code (e.g. +44 7700 900123) · Instagram / Telegram: @username · KakaoTalk: KakaoTalk ID",
    "WhatsApp: 국가번호를 붙인 전화번호 · 인스타그램/텔레그램: @아이디 · 카카오톡: 카카오톡 ID",
  ];
  let cur = 1; // 지금 보이는 단계(창을 닫아도 남는다)

  // 날짜 — 한국 시간 오늘(YYYY-MM-DD). 날짜 칸 값과 같은 형식이라 글자 비교로 앞뒤를 잴 수 있다
  function today() {
    const p = Object.fromEntries(new Intl.DateTimeFormat("en", { timeZone: "Asia/Seoul", year: "numeric", month: "2-digit", day: "2-digit" })
      .formatToParts(new Date()).map((x) => [x.type, x.value]));
    return `${p.year}-${p.month}-${p.day}`;
  }
  // 날짜 문자열을 UTC 자정으로 읽어 계산한다(브라우저 시간대·서머타임 영향 없게)
  const addDays = (ymd, n) => { const d = new Date(ymd + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  const stayDays = (a, d) => Math.round((Date.parse(d + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000) + 1;

  const applyRules = {
    guestName: need(F.guestName),
    email: () => {
      const s = val(F.email);
      if (!s) return T.fill;
      if (F.email.validity.typeMismatch || !/^[^\s@]+@[^\s@]+$/.test(s)) return T.email;
      // 브라우저 type=email 은 @ 앞(로컬 부분)의 점 자리·길이를 보지 않는다 → 서버 @Email(Hibernate Validator)과 같게
      // 64자 초과, 맨 앞·맨 뒤 점, 점 두 개 연속을 여기서 막는다(그대로 보내면 서버 400 이 칸 이름만 알려 줘 무엇이 틀렸는지 모른다)
      const local = s.slice(0, s.lastIndexOf("@"));
      if (local.length > 64 || /^\.|\.$|\.\./.test(local)) return T.email;
      return lenErr(F.email, s);
    },
    countryName: need(F.countryName),
    chatApp: pick(F, "chatApp"),
    chatAppId: need(F.chatAppId),
    guestCount: pick(F, "guestCount"),
    arrivalDate: () => {
      const a = F.arrivalDate.value;
      if (!a) return T.date;
      return a < today() ? T.arrival : null;
    },
    departureDate: () => {
      const a = F.arrivalDate.value, d = F.departureDate.value;
      if (!d) return T.date;
      return a && (d < a || stayDays(a, d) > MAX_DAYS) ? T.stay : null;
    },
    stayType: pick(F, "stayType"),
    wishActivityKeys: () => (box.querySelector("input:checked") ? null : T.chooseAny),
    wishNote: optional(F.wishNote),
    fitnessLevel: pick(F, "fitnessLevel"),
    foodRestriction: optional(F.foodRestriction),
    airportPickupYn: pick(F, "airportPickupYn"),
    selfIntro: optional(F.selfIntro),
    referralNote: optional(F.referralNote),
    costAgreed: tick(F.costAgreed),
    safetyAgreed: tick(F.safetyAgreed),
    filmingConsent: pick(F, "filmingConsent"),
    privacyAgreed: tick(F.privacyAgreed),
  };

  // 「하고 싶은 것」 — 창을 처음 열 때 한 번 체험 카드에서 만든다
  function buildActivities() {
    if (box.childElementCount) return;
    document.querySelectorAll("#together .card[data-photos]").forEach((card) => {
      const key = card.dataset.photos;
      if (!/^[a-z0-9-]{1,30}$/.test(key)) return; // 서버가 받는 키 형식만
      const input = Object.assign(document.createElement("input"), { type: "checkbox", name: "wishActivityKeys", value: key });
      const text = document.createElement("span");
      text.append(...[...card.querySelectorAll(":scope > h3 > span[lang]")].map((s) => s.cloneNode(true)));
      const label = Object.assign(document.createElement("label"), { className: "sv-check" });
      label.append(input, text);
      box.append(label);
    });
  }

  // 「어디서 알게 되셨나요?」 선택지는 두 언어 span 을 못 넣어 창을 열 때 고른 언어로 바꾼다
  // (창이 열려 있는 동안에는 바깥의 언어 버튼을 누를 수 없다)
  function localizeOptions() {
    const l = lang();
    F.referralSource.querySelectorAll("option[data-en]").forEach((o) => { o.textContent = o.dataset[l]; });
  }

  // 날짜 칸 범위(도착일 ≥ 오늘, 도착일 ≤ 출발일 ≤ 도착일 + 4일)와 「→ N일」 표시
  function syncDates() {
    const a = F.arrivalDate.value, d = F.departureDate.value;
    F.arrivalDate.min = today();
    F.departureDate.min = a || today();
    F.departureDate.max = a ? addDays(a, MAX_DAYS - 1) : "";
    const n = a && d && d >= a ? stayDays(a, d) : 0;
    const days = $("sv-apply-days");
    days.hidden = !(n >= 1 && n <= MAX_DAYS);
    setBi(days, days.hidden ? null : [`→ ${n} day${n > 1 ? "s" : ""}`, `→ ${n}일`]);
  }
  const syncChatHelp = () => setBi($("sv-apply-chat-help"), CHAT_HELP[F.chatApp.value] || CHAT_HELP_ALL);
  const syncReferral = () => { applyForm.querySelector('[data-field="referralNote"]').hidden = F.referralSource.value !== "OTHER"; };
  const syncSend = () => { sendBtn.disabled = !(F.costAgreed.checked && F.safetyAgreed.checked && F.privacyAgreed.checked); };
  function syncAll() { syncDates(); syncChatHelp(); syncReferral(); syncSend(); }

  function go(s) {
    cur = s;
    applyForm.hidden = false;
    applyDone.hidden = true;
    progress.hidden = false;
    steps.forEach((el) => { el.hidden = +el.dataset.step !== s; });
    setBi(progress, [`${s} / 3 · ${STEP_NAMES[s][0]}`, `${s} / 3 · ${STEP_NAMES[s][1]}`]);
    showMsg(apply, null);
    apply.scrollTop = 0;
  }

  function openApply(me) {
    buildActivities();
    localizeOptions();
    if (!F.guestName.value && me.displayName) F.guestName.value = me.displayName.slice(0, F.guestName.maxLength);
    if (!F.email.value && me.email) F.email.value = me.email.slice(0, F.email.maxLength); // 카카오 계정은 이메일이 없어 빈칸
    syncAll();
    go(cur);
    if (!apply.open) apply.showModal();
  }

  function showApplyDone(body) {
    const first = body.guestName.split(/\s+/)[0];
    const app = CHAT_NAMES[body.chatApp];
    setBi($("sv-apply-done-title"), [`Thanks, ${first}! We got your application.`, `${body.guestName} 님, 신청서를 받았어요.`]);
    setBi($("sv-apply-done-text"), [`We'll check and get back to you quickly on ${app[0]}.`, `확인 후 ${app[1]}으로 빠르게 연락드릴게요.`]);
    applyForm.reset();
    clearErrors(applyForm);
    syncAll();
    cur = 1;
    applyForm.hidden = true;
    progress.hidden = true;
    applyDone.hidden = false;
    showMsg(apply, null);
    apply.scrollTop = 0;
    applyDone.querySelector("[data-close]").focus();
  }

  // 서버 검사(400)에 걸림 — 응답의 칸 이름(invalidParams)으로 단계를 찾아 알려 준다. 3단계에 머물고 [이전] 으로 고치게 한다
  function applyBadRequest(e) {
    const params = (e.data && e.data.invalidParams) || {};
    const names = [...new Set(Object.keys(params).map((k) => k.replace(/[[.].*$/, "")))]; // wishActivityKeys[0] → wishActivityKeys
    const fields = names.map((n) => applyForm.querySelector(`[data-field="${CSS.escape(n)}"]`)).filter(Boolean);
    fields.forEach((f) => setErr(f, T.check));
    // 날짜 규칙(오늘 이후·1~5일)은 서버가 칸 이름 없이 문구로만 알려 줄 수 있다
    if (names.some((n) => /date/i.test(n)) || (!fields.length && /도착|출발|기간|날짜/.test(e.message || ""))) {
      for (const n of ["arrivalDate", "departureDate"]) {
        setErr(applyForm.querySelector(`[data-field="${n}"]`), applyRules[n]() || T.check);
      }
      showMsg(apply, T.dates);
      return;
    }
    const s = fields.length ? Math.min(...fields.map((f) => +f.closest("[data-step]").dataset.step)) : 0;
    showMsg(apply, s ? [`Please check step ${s} — ${STEP_NAMES[s][0]}.`, `${s}단계 「${STEP_NAMES[s][1]}」 칸을 확인해 주세요.`] : T.checkAll);
  }

  async function sendApply() {
    // 앞 단계도 다시 본다(날짜가 바뀌었거나 자정이 지났을 수 있다). 문제가 있는 첫 단계로 돌아간다
    for (const s of [1, 2, 3]) {
      const bad = validate(fieldsOf(s), applyRules);
      if (bad) { if (s !== cur) go(s); focusField(bad); return; }
    }
    const source = F.referralSource.value || null;
    const body = {
      guestName: val(F.guestName),
      email: val(F.email),
      countryName: val(F.countryName),
      chatApp: F.chatApp.value,
      chatAppId: val(F.chatAppId),
      guestCount: Number(F.guestCount.value),
      arrivalDate: F.arrivalDate.value,
      departureDate: F.departureDate.value,
      stayType: F.stayType.value,
      wishActivityKeys: [...box.querySelectorAll("input:checked")].map((c) => c.value),
      wishNote: orNull(F.wishNote),
      fitnessLevel: F.fitnessLevel.value,
      foodRestriction: orNull(F.foodRestriction),
      airportPickupYn: F.airportPickupYn.value,
      selfIntro: orNull(F.selfIntro),
      referralSource: source,
      referralNote: source === "OTHER" ? orNull(F.referralNote) : null,
      filmingConsent: F.filmingConsent.value,
      costAgreed: F.costAgreed.checked,
      safetyAgreed: F.safetyAgreed.checked,
      privacyAgreed: F.privacyAgreed.checked,
    };
    const err = await send(apply, "/web/data/survey/apply-to-stay", body);
    if (err) { handleError(err, "apply", apply, applyBadRequest); return; }
    showApplyDone(body);
  }

  applyForm.addEventListener("submit", (e) => e.preventDefault()); // 단계 버튼으로만 움직인다
  applyForm.addEventListener("click", (e) => {
    const b = e.target.closest("[data-act]");
    if (!b || isBusy(apply)) return;
    if (b.dataset.act === "back") {
      go(cur - 1);
      progress.focus({ preventScroll: true }); // 누른 버튼이 숨으니 단계 표시로 초점을 옮긴다
    } else if (b.dataset.act === "next") {
      const bad = validate(fieldsOf(cur), applyRules);
      if (bad) { focusField(bad); return; }
      go(cur + 1);
      progress.focus({ preventScroll: true });
    } else if (b.dataset.act === "send") {
      sendApply();
    }
  });

  // ── 이벤트 ───────────────────────────────────────────────────
  wire(ask);
  wire(apply);
  clearOnInput(askForm);
  clearOnInput(applyForm);
  // clearOnInput 다음에 둔다 — 날짜는 고른 즉시 규칙을 다시 알려 준다(오류 줄을 지운 뒤 다시 판단)
  applyForm.addEventListener("change", (e) => {
    const name = e.target.name;
    if (name === "arrivalDate" || name === "departureDate") {
      syncDates();
      for (const n of ["arrivalDate", "departureDate"]) {
        if (F[n].value) setErr(applyForm.querySelector(`[data-field="${n}"]`), applyRules[n]());
      }
    } else if (name === "chatApp") {
      syncChatHelp();
    } else if (name === "referralSource") {
      syncReferral();
    } else if (name === "costAgreed" || name === "safetyAgreed" || name === "privacyAgreed") {
      syncSend();
    }
  });

  const OPEN = { ask: openAsk, apply: openApply };
  // 질문·신청 링크를 가로챈다: 로그인(처음이면 가입) → 같은 페이지에서 창
  document.addEventListener("click", async (e) => {
    const a = e.target.closest("[data-survey]");
    if (!a || !OPEN[a.dataset.survey]) return;
    e.preventDefault();
    const kind = a.dataset.survey;
    const me = await A.ensureLogin(kind);
    if (me) OPEN[kind](me); // 로그인 창을 그냥 닫았으면 아무 일도 없다
  });
})();
