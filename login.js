/*
  Busan Friend 웹 로그인 — 오른쪽 위 「로그인」 버튼과 로그인·가입 창(index.html 의 dialog#auth).

  - 구글: 공식 버튼(GIS). 버튼을 그리기 전에 `POST /api/auth/nonce` 로 1회용 nonce 를 받아 initialize({ nonce }) 에 넣고,
    받은 id_token 을 `POST /api/auth/social/login` 에 보낸다(clientKind=WEB). nonce 는 한 번 쓰면 끝이고 10분 뒤 만료되므로
    로그인을 한 번 시도할 때마다·만료 30초 전에 새로 받아 버튼을 다시 그린다. (nonce 응답이 함께 내려 주는 bf_oauth_bind 쿠키는 같은 주소라 저절로 실린다)
  - 카카오: 서버가 카카오와 직접 주고받는다. 버튼을 누르면 `/api/auth/social/kakao/authorize?clientKind=WEB&returnTo=/` 로 페이지를 옮기고,
    카카오 로그인이 끝나면 서버가 `/#bf_handoff=…`(취소·장애면 `/#bf_login_error=CANCELLED|UNAVAILABLE`)로 돌려보낸다.
    돌아오면 주소 # 뒤 값을 곧바로 지우고 `POST /api/auth/social/handoff {handoff, clientKind:"WEB"}` 를 보낸다 — 응답은 social/login 과 같다.
    페이지를 떠나므로 열려던 질문·신청서 창과 언어를 sessionStorage(bf_web_login_return)에 적어 두었다가, 돌아와 로그인이 끝나면 그 창을 다시 연다
    (창에 적던 글은 페이지를 떠나며 사라진다).
  - 가입 안 된 계정이면 약관 동의를 받아 `POST /api/auth/social/signup` 으로 가입한다.
    회원가입은 웹에서만 한다. 관리자 화면에는 가입이 없고, 관리자는 웹에서 가입한 계정의 권한을 DB 에서 바꿔 만든다.
  - 가입한 회원이라도 로그인 응답에 pendingAgreements(새 필수 약관·올라간 버전)가 있으면 같은 화면으로 재동의를 받아
    `POST /api/agreements` 로 저장한 뒤 로그인을 끝낸다. 동의하지 않고 창을 닫으면 받은 토큰을 폐기한다.
  - 토큰은 이 브라우저의 localStorage(bf_web_auth)에 둔다. 서버 없는 정적 사이트라 HttpOnly 쿠키를 쓸 수 없다.
    다시 들어오면 `/api/auth/me` 로 확인한다.
  - 401·403 규칙(서버 오류 코드 표와 같음): 401 만 「로그인이 풀렸을 수 있다」로 본다 → refresh 한 번 → 원래 요청 한 번 더 →
    그래도 401 이면 토큰을 지우고 로그아웃 상태. 403(권한 없음·보안 장치 거절)·5xx·네트워크 오류는 토큰을 지우지 않는다.
    refresh 는 한 번 쓰면 폐기되므로 탭 사이 잠금(Web Locks `bf-web-refresh`, 없는 브라우저는 잠금 없이) 안에서 하고,
    다른 탭이 먼저 새 토큰을 저장했으면 그것을 쓴다.
  - bf-back(/api)이 있는 주소에서만 켠다. busanfriend.com 은 아직 GitHub Pages 라 /api 가 없다
    → busanfriend.com 을 오라클로 옮길 때(6단계) AUTH_HOSTS 에 busanfriend.com·www.busanfriend.com 을 넣는다.
  - 구글 client ID 는 공개용 값이다.
  - 다른 스크립트(survey.js — 질문·신청서 창)가 쓸 수 있게 window.bfAuth 를 연다(이 주소에서만 생긴다):
      ensureLogin(reason) 로그인돼 있으면 바로 me, 아니면 로그인 창을 안내 줄(#auth-why)과 함께 열고
                          로그인이 끝나면 me, 그냥 닫으면 null. reason: "ask" | "apply" (안내 문구)
                          카카오로 페이지를 떠나면 이 약속은 끝나지 않는다 — 대신 돌아와 로그인한 뒤 그 창의 링크(data-survey)를 다시 눌러 연다.
      authedFetch(path, { method, body })  저장된 토큰으로 /api 를 부른다. 위 401 규칙대로 refresh 한 번 뒤 다시 부르고,
                          로그인이 풀렸으면 토큰을 지우고(me=null) 에러를 던진다(e.status·e.data 유지). 그 밖의 오류는 토큰을 둔 채 던진다.
      me()                지금 로그인한 계정(/auth/me 응답) 또는 null
*/
(() => {
  const AUTH_HOSTS = ["busanfriend.duckdns.org"];
  if (!AUTH_HOSTS.includes(location.hostname)) return;

  const API = "/api";
  const GOOGLE_CLIENT_ID = "71800727639-lf57ovtb1mkliub1odm6tj637nof5nnn.apps.googleusercontent.com"; // 구글 OAuth 클라이언트 busanfriend-web
  const STORE = "bf_web_auth";
  const RETURN = "bf_web_login_return"; // 카카오로 떠날 때 적어 두는 것 { survey, lang, at } (sessionStorage — 이 탭에서만)

  // ── 카카오에서 돌아왔는지: 주소 # 뒤 값은 읽자마자 지운다(방문 기록·공유·새로고침에 남지 않게) ──
  // 다른 화면 코드보다 먼저(동기로) 해야 언어(?lang=ko)도 페이지 스크립트가 그리기 전에 되살릴 수 있다.
  const back = (() => {
    const m = /^#(bf_handoff|bf_login_error)=([^&]*)/.exec(location.hash);
    if (!m) return null;
    history.replaceState(null, "", location.pathname + location.search);
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(RETURN)); sessionStorage.removeItem(RETURN); } catch { /* 저장소를 못 쓰는 브라우저 */ }
    if (!saved || typeof saved.at !== "number" || Date.now() - saved.at > 30 * 60 * 1000) saved = {};
    // 페이지 아래 언어 스크립트가 이 값으로 setLang 을 부른다(주소에 ?lang=ko 도 다시 붙는다)
    if (saved.lang === "ko") document.documentElement.dataset.lang = "ko";
    let value = "";
    try { value = decodeURIComponent(m[2]); } catch { /* 깨진 값 — 아래에서 실패로 안내 */ }
    return {
      handoff: m[1] === "bf_handoff" ? value : null,
      error: m[1] === "bf_login_error" ? (value || "FAILED") : null,
      survey: saved.survey === "ask" || saved.survey === "apply" ? saved.survey : null,
    };
  })();

  const $ = (id) => document.getElementById(id);
  const btn = $("login-btn"), dlg = $("auth"), msg = $("auth-msg");
  const lang = () => (document.documentElement.dataset.lang === "ko" ? "ko" : "en");
  // 두 언어를 나란히 넣고 CSS 가 고르지 않은 쪽을 숨긴다(첫 화면과 같은 방식)
  const bi = (en, ko) => `<span lang="en">${en}</span><span lang="ko">${ko}</span>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ── 외부 SDK: 이 주소에서만 불러온다 (카카오는 SDK 없이 서버로 페이지를 옮긴다) ──
  {
    const s = document.createElement("script");
    s.src = "https://accounts.google.com/gsi/client";
    s.async = true;
    document.head.appendChild(s);
  }

  // ── 토큰 보관 ─────────────────────────────────────────────────
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } };
  const save = (t) => localStorage.setItem(STORE, JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken }));
  const clear = () => localStorage.removeItem(STORE);

  // refresh 한 번 — old 는 401 을 받았을 때 쓰던 토큰. 새 토큰(저장까지 끝낸 것)을 돌려준다.
  // 같은 refresh 는 한 번만 쓸 수 있어 탭 사이 잠금 안에서 한다. 다른 탭이 먼저 바꿔 저장했으면 서버에 묻지 않고 그것을 쓴다.
  // 실패하면 서버 오류를 그대로 던진다 — 401 이면 로그인이 풀린 것, 그 밖(5xx·네트워크)은 토큰을 지우지 않는다.
  // 다른 탭이 이미 로그아웃해 저장된 토큰이 없으면 401 로 던진다.
  function refresh(old) {
    const run = async () => {
      const cur = load();
      if (!cur) throw Object.assign(new Error(""), { status: 401 });
      if (cur.refreshToken !== old.refreshToken) return cur;
      try {
        save(await api("/auth/refresh", { method: "POST", body: { refreshToken: cur.refreshToken } }));
        return load();
      } catch (e) {
        // 잠금이 없는 브라우저: 그사이 다른 탭이 먼저 재발급해 저장했으면 그것을 쓴다
        const now = load();
        if (e.status === 401 && now && now.refreshToken !== cur.refreshToken) return now;
        throw e;
      }
    };
    return navigator.locks && navigator.locks.request ? navigator.locks.request("bf-web-refresh", run) : run();
  }

  async function api(path, { method = "GET", body, token } = {}) {
    const headers = {};
    if (body) headers["Content-Type"] = "application/json";
    if (token) headers.Authorization = "Bearer " + token;
    const res = await fetch(API + path, { method, headers, body: body ? JSON.stringify(body) : undefined });
    const data = res.status === 204 ? null : await res.json().catch(() => null);
    if (!res.ok) {
      const e = new Error((data && data.message) || "");
      e.status = res.status;
      e.data = data; // 400 응답의 invalidParams(어느 칸인지) 등 — survey.js 가 쓴다
      throw e;
    }
    return data;
  }

  // ── 화면 ──────────────────────────────────────────────────────
  let me = null;       // /auth/me 응답 { pkAccount, authType, displayName, email }
  // 약관 동의 단계에서만 쓴다.
  //  - 가입:   { mode: "signup", ticket, items }      — 가입 안 된 계정
  //  - 재동의: { mode: "reconsent", tokens, items }   — 가입한 회원인데 필수 약관이 새로 생겼거나 버전이 올라감
  let consent = null;
  let waiter = null;   // ensureLogin 이 로그인 창 결과를 기다리는 중이면 그 resolve (창이 닫힐 때 me 또는 null 로 부른다)
  let waitReason = null; // waiter 가 있을 때 그 이유("ask"|"apply") — 카카오로 떠날 때 적어 둔다
  let shown = "login"; // 지금 보이는 단계(login·signup·term·account)

  // l: 언어 버튼을 누른 순간에는 아직 바뀌기 전이라, 누른 버튼의 언어를 넘겨받는다
  function render(l = lang()) {
    btn.hidden = false;
    document.body.classList.add("auth-on"); // 좁은 화면에서 로고를 버튼 묶음 아래로 내린다(index.html CSS)
    if (me) {
      btn.textContent = me.displayName || (l === "ko" ? "내 계정" : "My account");
      btn.setAttribute("aria-label", l === "ko" ? "내 계정" : "My account");
    } else {
      btn.innerHTML = bi("Log in", "로그인");
      btn.removeAttribute("aria-label");
    }
  }

  function step(name) {
    shown = name;
    dlg.querySelectorAll(".auth-step").forEach((el) => (el.hidden = el.dataset.step !== name));
    if (name !== "term") showMsg(null);
  }

  function showMsg(html, isError = true) {
    msg.hidden = !html;
    msg.classList.toggle("error", !!html && isError);
    msg.innerHTML = html || "";
  }
  // 서버가 돌려준 문구는 응답이 있을 때(e.status)만 쓴다.
  // 네트워크 오류는 브라우저 문구("Failed to fetch" 등) 대신 준비한 두 언어 안내를 보인다.
  const showError = (e, en, ko) => showMsg(e && e.status && e.message ? esc(e.message) : bi(en, ko));
  const busy = (on) => dlg.classList.toggle("auth-busy", on);

  // 로그인 실패 안내. code: 카카오에서 돌아온 #bf_login_error 값, 또는 서버 오류 본문의 errorCode
  //  - 취소 → 취소 안내 / 제공자·서버 장애(503) → 잠시 뒤 / 401(증명·nonce·handoff 가 틀림·만료) → 다시 시도
  //  - 그 밖(403 계정 상태 등)은 지금처럼 서버 문구
  function showLoginError(e, code = e && e.data && e.data.errorCode) {
    if (code === "CANCELLED") {
      showMsg(bi("Kakao login was cancelled.", "카카오 로그인을 취소했습니다."));
    } else if (code === "UNAVAILABLE" || code === "PROVIDER_UNAVAILABLE" || code === "AUTH_UNAVAILABLE" || (e && e.status === 503)) {
      showMsg(bi("Login is not available right now. Please try again in a moment.", "지금은 로그인할 수 없습니다. 잠시 뒤 다시 시도해 주세요."));
    } else if (!e || e.status === 401) {
      showMsg(bi("Login failed. Please try again.", "로그인에 실패했습니다. 다시 시도해 주세요."));
    } else {
      showError(e, "Login failed. Please try again.", "로그인에 실패했습니다. 다시 시도해 주세요.");
    }
  }

  function open() {
    if (me) {
      $("auth-name").textContent = me.displayName || "";
      $("auth-email").textContent = me.email || "";
      step("account");
    } else {
      step("login");
    }
    if (!dlg.open) dlg.showModal();
    if (!me) renderGoogle(); // 창이 열린 뒤에 그려야 버튼 폭을 잴 수 있다
  }

  // ── 구글: 공식 버튼(누를 때마다 구글 로그인 창이 열린다) + 서버 nonce ──
  // gNonce: 지금 버튼에 넣은 nonce { value, until } — 한 번 로그인을 시도하면(성공·실패 모두) 쓴 것이라 null 로 비운다.
  // nonce 를 못 받으면(서버 장애 등) nonce 없이 그린다 — 서버가 nonce 를 요구하면 로그인 때 NONCE_INVALID 로 거절된다.
  let gNonce = null, gDrawing = null, gTimer = 0;
  const gLogin = (r) => { gNonce = null; socialLogin("GOOGLE", r.credential); };
  async function fetchNonce() {
    try {
      const d = await api("/auth/nonce", { method: "POST" });
      if (d && d.nonce) return { value: d.nonce, until: Date.now() + Math.max(60, (Number(d.expiresIn) || 600) - 30) * 1000 };
    } catch { /* 아래로 */ }
    return { value: null, until: 0 };
  }
  function renderGoogle() {
    const g = window.google && window.google.accounts && window.google.accounts.id;
    if (!g) { setTimeout(() => { if (dlg.open && !me) renderGoogle(); }, 300); return; }
    if (gDrawing) return; // 이미 nonce 를 받아 그리는 중
    gDrawing = (async () => {
      if (!gNonce || Date.now() >= gNonce.until) {
        gNonce = await fetchNonce();
        const cfg = { client_id: GOOGLE_CLIENT_ID, callback: gLogin };
        if (gNonce.value) cfg.nonce = gNonce.value;
        g.initialize(cfg); // 다시 부르면 마지막 설정(새 nonce)으로 바뀐다 → 아래에서 버튼도 다시 그린다
        // 창을 열어 둔 채 nonce 가 만료되면 새로 받아 다시 그린다
        clearTimeout(gTimer);
        if (gNonce.until) gTimer = setTimeout(() => { if (dlg.open && !me && shown === "login") { gNonce = null; renderGoogle(); } }, gNonce.until - Date.now());
      }
      const box = $("auth-google");
      g.renderButton(box, {
        type: "standard", theme: "outline", size: "large", text: "continue_with",
        shape: "rectangular", logo_alignment: "left", width: Math.min(300, box.clientWidth || 300), locale: lang(),
      });
    })().finally(() => { gDrawing = null; });
  }

  // ── 카카오: 서버가 카카오와 직접 주고받는다 → 이 페이지를 떠났다가 /#bf_handoff=… 로 돌아온다 ──
  function kakaoLogin() {
    // 돌아왔을 때 되살릴 것: 열려던 질문·신청서 창, 언어(돌아오는 주소는 "/" 하나라 ?lang=ko 가 빠진다)
    try { sessionStorage.setItem(RETURN, JSON.stringify({ survey: waiter ? waitReason : null, lang: lang(), at: Date.now() })); } catch { /* 저장소를 못 쓰면 창만 되살리지 못한다 */ }
    busy(true);
    showMsg(bi("Moving to Kakao…", "카카오로 이동하는 중…"), false);
    location.href = API + "/auth/social/kakao/authorize?clientKind=WEB&returnTo=" + encodeURIComponent("/");
  }

  // 카카오에서 돌아온 뒤 — 로그인 창을 열고 handoff 로 로그인을 마친다(가입·재동의도 같은 창에서)
  function resumeKakao() {
    if (me) { // 그사이 다른 탭에서 로그인됨 — handoff 는 쓰지 않고(2분 뒤 서버에서 사라진다) 열려던 창만 연다
      if (back.survey) reopenSurvey(back.survey);
      return;
    }
    if (back.survey) {
      // 로그인·가입이 끝나 창이 닫히면 열려던 창을 다시 연다(그냥 닫으면 아무 일도 없다 — ensureLogin 과 같다)
      waitReason = back.survey;
      waiter = (m) => { if (m) reopenSurvey(back.survey); };
      showWhy(back.survey);
    }
    open();
    if (back.error || !back.handoff) { showLoginError(null, back.error || "FAILED"); return; }
    finishLogin(() => api("/auth/social/handoff", { method: "POST", body: { handoff: back.handoff, clientKind: "WEB" } }));
  }
  // survey.js 가 링크(data-survey) 누르기를 받아 ensureLogin → 창을 연다. 로그인돼 있으니 바로 열린다.
  function reopenSurvey(kind) {
    const a = document.querySelector(`[data-survey="${kind}"]`);
    if (a) a.click();
  }

  function socialLogin(provider, credential) {
    return finishLogin(() => api("/auth/social/login", { method: "POST", body: { provider, credential, clientKind: "WEB" } }))
      .finally(() => { if (provider === "GOOGLE" && dlg.open && !me && shown === "login") renderGoogle(); }); // 쓴 nonce 대신 새 nonce 로
  }

  // 로그인 응답(social/login·social/handoff 같은 모양) 처리 — 토큰 저장 / 가입 약관 동의 / 재동의
  async function finishLogin(request) {
    busy(true);
    showMsg(bi("Logging in…", "로그인 중…"), false);
    try {
      const r = await request();
      if (r.status === "SIGNUP_REQUIRED") {
        consent = { mode: "signup", ticket: r.signupTicket, items: r.requiredAgreements || [] };
        showConsent();
      } else if (r.pendingAgreements && r.pendingAgreements.length) {
        // 토큰은 동의를 마친 뒤에 저장한다. 동의하지 않고 창을 닫으면 이 토큰을 폐기한다(아래 close 이벤트).
        consent = { mode: "reconsent", tokens: r, items: r.pendingAgreements };
        showConsent();
      } else {
        await loggedIn(r);
      }
    } catch (e) {
      showLoginError(e);
    } finally {
      busy(false);
    }
  }

  async function loggedIn(tokens) {
    save(tokens);
    me = await api("/auth/me", { token: tokens.accessToken });
    render();
    dlg.close();
  }

  // ── 약관 동의: 가입·재동의 ─────────────────────────────────────
  function showConsent() {
    const re = consent.mode === "reconsent";
    $("auth-consent-title").innerHTML = re ? bi("Updated terms", "약관 변경 안내") : bi("Create your account", "회원가입");
    $("auth-consent-sub").innerHTML = re
      ? bi("Our terms have changed. Please agree to continue. The terms are in English and Korean; if they differ, the Korean version applies.", "약관이 바뀌었습니다. 동의하면 로그인이 끝납니다.")
      : bi("Agree to the terms below to finish signing up. The terms are in English and Korean; if they differ, the Korean version applies.", "아래 약관에 동의하면 가입이 끝납니다.");
    $("auth-signup").innerHTML = re ? bi("Agree and continue", "동의하고 계속하기") : bi("Agree and sign up", "동의하고 가입하기");
    const list = $("auth-terms");
    list.innerHTML = consent.items.map((it, i) => `
      <li>
        <label><input type="checkbox" data-i="${i}">
          <span class="auth-tag${it.isRequired ? " req" : ""}">${it.isRequired ? bi("Required", "필수") : bi("Optional", "선택")}</span>
          <span>${esc(it.title)}</span></label>
        <button class="auth-link" type="button" data-view="${esc(it.itemKey)}">${bi("View", "보기")}</button>
      </li>`).join("");
    $("auth-all").checked = false;
    sync();
    step("signup");
  }

  const boxes = () => [...$("auth-terms").querySelectorAll("input[type=checkbox]")];
  function sync() {
    const all = boxes();
    $("auth-all").checked = all.length > 0 && all.every((b) => b.checked);
    $("auth-signup").disabled = !consent || consent.items.some((it, i) => it.isRequired && !all[i].checked);
  }

  async function submitConsent() {
    const all = boxes();
    const c = consent;
    const decisions = c.items.map((it, i) => ({ itemKey: it.itemKey, version: it.version, isAgreed: all[i].checked }));
    busy(true);
    showMsg(c.mode === "reconsent" ? bi("Saving…", "저장하는 중…") : bi("Creating your account…", "가입하는 중…"), false);
    try {
      let tokens = c.tokens;
      if (c.mode === "reconsent") {
        await api("/agreements", { method: "POST", body: { decisions }, token: tokens.accessToken });
      } else {
        tokens = await api("/auth/social/signup", { method: "POST", body: { signupTicket: c.ticket, decisions, clientKind: "WEB" } });
      }
      consent = null; // 창을 닫을 때 토큰을 폐기하지 않게 먼저 비운다
      await loggedIn(tokens);
    } catch (e) {
      // 가입 표(ticket)는 15분이 지나면 만료된다 → 처음부터 다시 로그인하게 한다
      if (e.status === 401) {
        consent = null;
        step("login");
        renderGoogle();
        showMsg(bi("Your session expired. Please log in again.", "시간이 지나 만료됐습니다. 다시 로그인해 주세요."));
      } else {
        showError(e, "Something went wrong. Please try again.", "처리하지 못했습니다. 다시 시도해 주세요.");
      }
    } finally {
      busy(false);
    }
  }

  async function viewTerm(itemKey) {
    $("auth-term-title").textContent = "";
    $("auth-term-body").innerHTML = "";
    step("term");
    try {
      const d = await api("/common/agree-items/" + encodeURIComponent(itemKey));
      $("auth-term-title").textContent = (d.item && d.item.title) || "";
      $("auth-term-body").innerHTML = (d.sections || [])
        .map((s) => `${s.label ? `<h4>${esc(s.label)}</h4>` : ""}<p>${esc(s.body)}</p>`).join("");
    } catch (e) {
      showError(e, "Could not load the terms.", "약관을 불러오지 못했습니다.");
    }
  }

  async function logout() {
    const t = load();
    if (t) {
      // access 와 refresh 를 함께 보낸다. 서버는 access 가 유효하면 access 로, 만료·폐기됐으면 본문의 refresh 로 끊는다
      // (서버 /auth/logout 은 로그인 없이 부를 수 있고 항상 204 라, access 만 보내면 만료 뒤에는 refresh 가 서버에 남는다).
      // 실패해도 이 브라우저에서는 지운다.
      try {
        await api("/auth/logout", { method: "POST", token: t.accessToken, body: { refreshToken: t.refreshToken } });
      } catch { /* 아래에서 지운다 */ }
    }
    clear();
    me = null;
    render();
    dlg.close();
  }

  // ── 다시 들어왔을 때 로그인 상태 되살리기 ─────────────────────
  // 401 이면 authedFetch 가 refresh 한 번 → 다시 묻고, 그래도 401 이면 토큰을 지운다.
  // 403·5xx·네트워크 오류는 토큰을 두고 이번에만 로그인 안 된 것으로 보인다(다음에 들어올 때 다시 확인).
  async function restore() {
    if (load()) {
      try { me = await authedFetch("/auth/me"); } catch { me = null; }
    }
    render();
  }

  // ── 이벤트 ───────────────────────────────────────────────────
  btn.onclick = open;
  dlg.querySelector(".act-close").onclick = () => dlg.close();
  // 창 바깥(배경)을 눌렀다 뗐을 때만 닫는다.
  // 이 창은 안쪽 여백이 있어 e.target === dlg 만 보면 창 안 빈 곳을 눌러도, 글자를 끌다 밖에서 놓아도 닫힌다.
  const outside = (e) => {
    const r = dlg.getBoundingClientRect();
    return e.target === dlg && (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom);
  };
  let downOutside = false;
  dlg.addEventListener("pointerdown", (e) => { downOutside = outside(e); });
  dlg.addEventListener("click", (e) => { if (downOutside && outside(e)) dlg.close(); downOutside = false; });
  dlg.addEventListener("close", () => {
    // 재동의하지 않고 닫으면 이미 받은 토큰을 서버에서 폐기한다(관리자 화면의 재동의 취소와 같은 처리)
    if (consent && consent.mode === "reconsent") {
      api("/auth/logout", {
        method: "POST", token: consent.tokens.accessToken, body: { refreshToken: consent.tokens.refreshToken },
      }).catch(() => {});
    }
    consent = null;
    // ensureLogin 이 기다리는 중이면 결과를 넘긴다 — 로그인이 끝나 닫혔으면 me, 그냥 닫았으면 null
    $("auth-why").hidden = true;
    if (waiter) { const w = waiter; waiter = null; waitReason = null; w(me); }
  });
  // 카카오로 가는 중에 브라우저 「뒤로」로 돌아오면 페이지가 그대로 되살아난다 → 「이동하는 중」 상태를 푼다
  window.addEventListener("pageshow", (e) => { if (e.persisted) { busy(false); showMsg(null); } });
  $("auth-kakao").onclick = kakaoLogin;
  $("auth-all").onchange = (e) => { boxes().forEach((b) => (b.checked = e.target.checked)); sync(); };
  $("auth-terms").addEventListener("change", sync);
  $("auth-terms").addEventListener("click", (e) => { const v = e.target.closest("[data-view]"); if (v) viewTerm(v.dataset.view); });
  $("auth-signup").onclick = submitConsent;
  $("auth-back").onclick = () => step("signup");
  $("auth-logout").onclick = logout;
  document.querySelectorAll(".langs a").forEach((a) => a.addEventListener("click", () => { if (me) render(a.dataset.l); }));

  const ready = restore();
  // 카카오에서 돌아왔으면 로그인 상태를 확인한 뒤 handoff 로 로그인을 마친다
  if (back) ready.then(resumeKakao, resumeKakao);

  // ── 다른 스크립트용: 로그인 확인·토큰 붙여 부르기 (survey.js) ─────
  function showWhy(reason) {
    const why = $("auth-why");
    why.innerHTML = reason === "apply"
      ? bi("Please log in to send your application.", "신청서를 보내려면 먼저 로그인해 주세요.")
      : bi("Please log in to send your question.", "질문을 보내려면 먼저 로그인해 주세요.");
    why.hidden = false;
  }

  async function ensureLogin(reason) {
    // 페이지를 막 열어 restore() 가 아직 안 끝났을 수 있다 → 끝난 뒤 판단한다
    try { await ready; } catch { /* 되살리기 실패 — 로그인 안 된 것으로 본다 */ }
    if (me) return me;
    if (waiter) { const w = waiter; waiter = null; w(null); }
    return new Promise((resolve) => {
      waiter = resolve;
      waitReason = reason;
      showWhy(reason);
      open(); // 로그인·가입·재동의가 끝나 창이 닫히면 close 이벤트에서 resolve
    });
  }

  // 로그인이 풀렸다 — 이 브라우저의 토큰을 지우고 로그아웃 상태로 그린다
  function signedOut() {
    clear();
    me = null;
    render();
  }

  // api() 와 같지만 저장된 토큰을 붙인다.
  // 401 → refresh 한 번(탭 잠금 안에서) → 원래 요청 한 번 더 → 또 401 이면 로그아웃 상태로 바꾸고 던진다.
  // refresh 가 401 이어도 로그아웃 상태. 403·5xx·네트워크 오류는 토큰을 그대로 두고 던진다
  // (예: 서버 앞 보안 장치가 요청 글을 막은 403 — 지우면 다시 로그인해도 같은 403 이 나 「다시 로그인」이 되풀이된다).
  async function authedFetch(path, { method = "GET", body } = {}) {
    const t = load();
    if (!t) { signedOut(); throw Object.assign(new Error(""), { status: 401 }); }
    try {
      return await api(path, { method, body, token: t.accessToken });
    } catch (e) {
      if (e.status !== 401) throw e;
    }
    let n;
    try {
      n = await refresh(t);
    } catch (re) {
      if (re.status === 401) signedOut();
      throw re;
    }
    try {
      return await api(path, { method, body, token: n.accessToken });
    } catch (e) {
      if (e.status === 401) signedOut();
      throw e;
    }
  }

  window.bfAuth = { ensureLogin, authedFetch, me: () => me };
})();
