/*
  Busan Friend 웹 로그인 — 오른쪽 위 「로그인」 버튼과 로그인·가입 창(index.html 의 dialog#auth).

  - 구글(공식 버튼)·카카오(JS SDK v1 팝업)로 id_token 을 받아 bf-back `POST /api/auth/social/login` 에 보낸다(clientKind=WEB).
  - 가입 안 된 계정이면 약관 동의를 받아 `POST /api/auth/social/signup` 으로 가입한다.
    회원가입은 웹에서만 한다. 관리자 화면에는 가입이 없고, 관리자는 웹에서 가입한 계정의 권한을 DB 에서 바꿔 만든다.
  - 가입한 회원이라도 로그인 응답에 pendingAgreements(새 필수 약관·올라간 버전)가 있으면 같은 화면으로 재동의를 받아
    `POST /api/agreements` 로 저장한 뒤 로그인을 끝낸다. 동의하지 않고 창을 닫으면 받은 토큰을 폐기한다.
  - 토큰은 이 브라우저의 localStorage(bf_web_auth)에 둔다. 서버 없는 정적 사이트라 HttpOnly 쿠키를 쓸 수 없다.
    다시 들어오면 `/api/auth/me` 로 확인하고, 만료됐으면 refresh 토큰으로 한 번 재발급한다(재발급은 한 번 쓴 refresh 를 폐기한다).
  - bf-back(/api)이 있는 주소에서만 켠다. busanfriend.com 은 아직 GitHub Pages 라 /api 가 없다
    → busanfriend.com 을 오라클로 옮길 때(6단계) AUTH_HOSTS 에 busanfriend.com·www.busanfriend.com 을 넣는다.
  - 카카오 JavaScript 키는 지도와 같은 map/kakao-key.js(window.KAKAO_JS_KEY)를 쓴다. 구글 client ID·카카오 JS 키는 공개용 값이다.
  - 다른 스크립트(survey.js — 질문·신청서 창)가 쓸 수 있게 window.bfAuth 를 연다(이 주소에서만 생긴다):
      ensureLogin(reason) 로그인돼 있으면 바로 me, 아니면 로그인 창을 안내 줄(#auth-why)과 함께 열고
                          로그인이 끝나면 me, 그냥 닫으면 null. reason: "ask" | "apply" (안내 문구)
      authedFetch(path, { method, body })  저장된 토큰으로 /api 를 부른다. 401·403 이면 refresh 한 번 뒤 다시 부르고,
                          refresh 가 안 되면 토큰을 지우고(me=null) 에러를 던진다(e.status·e.data 유지).
                          refresh 에 성공한 뒤의 401·403 은 로그인 문제가 아니라서 토큰을 그대로 두고 던진다
      me()                지금 로그인한 계정(/auth/me 응답) 또는 null
*/
(() => {
  const AUTH_HOSTS = ["busanfriend.duckdns.org"];
  if (!AUTH_HOSTS.includes(location.hostname)) return;

  const API = "/api";
  const GOOGLE_CLIENT_ID = "71800727639-lf57ovtb1mkliub1odm6tj637nof5nnn.apps.googleusercontent.com"; // 구글 OAuth 클라이언트 busanfriend-web
  const STORE = "bf_web_auth";

  const $ = (id) => document.getElementById(id);
  const btn = $("login-btn"), dlg = $("auth"), msg = $("auth-msg");
  const lang = () => (document.documentElement.dataset.lang === "ko" ? "ko" : "en");
  // 두 언어를 나란히 넣고 CSS 가 고르지 않은 쪽을 숨긴다(첫 화면과 같은 방식)
  const bi = (en, ko) => `<span lang="en">${en}</span><span lang="ko">${ko}</span>`;
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  // ── 외부 SDK: 이 주소에서만 불러온다 ───────────────────────────
  for (const src of ["https://accounts.google.com/gsi/client", "https://t1.kakaocdn.net/kakao_js_sdk/v1/kakao.min.js"]) {
    const s = document.createElement("script");
    s.src = src;
    s.async = true;
    document.head.appendChild(s);
  }

  // ── 토큰 보관 ─────────────────────────────────────────────────
  const load = () => { try { return JSON.parse(localStorage.getItem(STORE)); } catch { return null; } };
  const save = (t) => localStorage.setItem(STORE, JSON.stringify({ accessToken: t.accessToken, refreshToken: t.refreshToken }));
  const clear = () => localStorage.removeItem(STORE);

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

  // ── 구글: 공식 버튼(누를 때마다 구글 로그인 창이 열린다) ────────
  let googleReady = false;
  function renderGoogle() {
    const g = window.google && window.google.accounts && window.google.accounts.id;
    if (!g) { setTimeout(() => { if (dlg.open && !me) renderGoogle(); }, 300); return; }
    if (!googleReady) {
      g.initialize({ client_id: GOOGLE_CLIENT_ID, callback: (r) => socialLogin("GOOGLE", r.credential) });
      googleReady = true;
    }
    const box = $("auth-google");
    g.renderButton(box, {
      type: "standard", theme: "outline", size: "large", text: "continue_with",
      shape: "rectangular", logo_alignment: "left", width: Math.min(300, box.clientWidth || 300), locale: lang(),
    });
  }

  // ── 카카오: JS SDK v1 팝업 로그인 (관리자 화면과 같은 방식) ─────
  function kakaoLogin() {
    const K = window.Kakao;
    if (!K || !window.KAKAO_JS_KEY) { showMsg(bi("Kakao is still loading. Please try again in a moment.", "카카오를 불러오는 중입니다. 잠시 뒤 다시 눌러 주세요.")); return; }
    if (!K.isInitialized()) K.init(window.KAKAO_JS_KEY);
    showMsg(null);
    K.Auth.login({
      scope: "openid",
      success: (auth) => auth && auth.id_token
        ? socialLogin("KAKAO", auth.id_token)
        : showMsg(bi("Kakao login failed.", "카카오 로그인에 실패했습니다.")),
      fail: () => showMsg(bi("Kakao login failed.", "카카오 로그인에 실패했습니다.")),
    });
  }

  async function socialLogin(provider, credential) {
    busy(true);
    showMsg(bi("Logging in…", "로그인 중…"), false);
    try {
      const r = await api("/auth/social/login", { method: "POST", body: { provider, credential, clientKind: "WEB" } });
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
      showError(e, "Login failed. Please try again.", "로그인에 실패했습니다. 다시 시도해 주세요.");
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
      ? bi("Our terms have changed. Please agree to continue. The terms are written in Korean.", "약관이 바뀌었습니다. 동의하면 로그인이 끝납니다.")
      : bi("Agree to the terms below to finish signing up. The terms are written in Korean.", "아래 약관에 동의하면 가입이 끝납니다.");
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
      try {
        await api("/auth/logout", { method: "POST", token: t.accessToken });
      } catch (e) {
        // 페이지를 오래(access 1시간) 열어 두었으면 access 가 만료돼 거절된다
        // → 재발급한 access 로 다시 로그아웃해야 서버의 refresh 까지 폐기된다
        if (e.status === 401 || e.status === 403) {
          try {
            const n = await api("/auth/refresh", { method: "POST", body: { refreshToken: t.refreshToken } });
            await api("/auth/logout", { method: "POST", token: n.accessToken });
          } catch { /* refresh 도 이미 폐기·만료됨 — 이 브라우저에서만 지운다 */ }
        }
      }
    }
    clear();
    me = null;
    render();
    dlg.close();
  }

  // ── 다시 들어왔을 때 로그인 상태 되살리기 ─────────────────────
  async function restore() {
    const t = load();
    if (t) {
      try {
        me = await api("/auth/me", { token: t.accessToken });
      } catch (e) {
        if (e.status === 401 || e.status === 403) {
          try {
            const n = await api("/auth/refresh", { method: "POST", body: { refreshToken: t.refreshToken } });
            save(n);
            me = await api("/auth/me", { token: n.accessToken });
          } catch {
            // 같은 refresh 는 한 번만 쓸 수 있다. 다른 탭이 먼저 재발급해 새 토큰을 저장했으면 지우지 않고 그것을 쓴다.
            const cur = load();
            if (cur && cur.refreshToken !== t.refreshToken) {
              try { me = await api("/auth/me", { token: cur.accessToken }); } catch { me = null; }
            } else {
              clear();
              me = null;
            }
          }
        }
      }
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
      api("/auth/logout", { method: "POST", token: consent.tokens.accessToken }).catch(() => {});
    }
    consent = null;
    // ensureLogin 이 기다리는 중이면 결과를 넘긴다 — 로그인이 끝나 닫혔으면 me, 그냥 닫았으면 null
    $("auth-why").hidden = true;
    if (waiter) { const w = waiter; waiter = null; w(me); }
  });
  $("auth-kakao").onclick = kakaoLogin;
  $("auth-all").onchange = (e) => { boxes().forEach((b) => (b.checked = e.target.checked)); sync(); };
  $("auth-terms").addEventListener("change", sync);
  $("auth-terms").addEventListener("click", (e) => { const v = e.target.closest("[data-view]"); if (v) viewTerm(v.dataset.view); });
  $("auth-signup").onclick = submitConsent;
  $("auth-back").onclick = () => step("signup");
  $("auth-logout").onclick = logout;
  document.querySelectorAll(".langs a").forEach((a) => a.addEventListener("click", () => { if (me) render(a.dataset.l); }));

  const ready = restore();

  // ── 다른 스크립트용: 로그인 확인·토큰 붙여 부르기 (survey.js) ─────
  async function ensureLogin(reason) {
    // 페이지를 막 열어 restore() 가 아직 안 끝났을 수 있다 → 끝난 뒤 판단한다
    try { await ready; } catch { /* 되살리기 실패 — 로그인 안 된 것으로 본다 */ }
    if (me) return me;
    if (waiter) { const w = waiter; waiter = null; w(null); }
    return new Promise((resolve) => {
      waiter = resolve;
      const why = $("auth-why");
      why.innerHTML = reason === "apply"
        ? bi("Please log in to send your application.", "신청서를 보내려면 먼저 로그인해 주세요.")
        : bi("Please log in to send your question.", "질문을 보내려면 먼저 로그인해 주세요.");
      why.hidden = false;
      open(); // 로그인·가입·재동의가 끝나 창이 닫히면 close 이벤트에서 resolve
    });
  }

  // api() 와 같지만 저장된 토큰을 붙인다. 401·403 이면 restore() 와 같은 규칙으로 refresh 한 번 뒤 다시 부른다.
  async function authedFetch(path, { method = "GET", body } = {}) {
    const t = load();
    let last = Object.assign(new Error(""), { status: 401 });
    if (t) {
      try {
        return await api(path, { method, body, token: t.accessToken });
      } catch (e) {
        if (e.status !== 401 && e.status !== 403) throw e;
        last = e;
      }
      let token = null;
      let refreshed = false; // 이 호출이 refresh 에 성공해 받은 토큰인가
      try {
        const n = await api("/auth/refresh", { method: "POST", body: { refreshToken: t.refreshToken } });
        save(n);
        token = n.accessToken;
        refreshed = true;
      } catch (re) {
        if (!re.status) throw re; // 네트워크 오류 — 토큰은 그대로 두고 오류만 알린다
        // 같은 refresh 는 한 번만 쓸 수 있다. 다른 탭(또는 동시에 부른 요청)이 먼저 재발급해 저장했으면 그것을 쓴다.
        const cur = load();
        if (cur && cur.refreshToken !== t.refreshToken) token = cur.accessToken;
      }
      if (token) {
        try {
          return await api(path, { method, body, token });
        } catch (e) {
          // refresh 에 성공했으면 로그인은 살아 있다(서버 refresh 가 폐기·블랙리스트·탈퇴 계정을 401 로 거절한다).
          // 그 뒤의 401·403 은 로그인 문제가 아니라(예: 서버 앞 보안 장치가 요청 글을 막은 403) 지우지 않고 그대로 던진다.
          // 지우면 다시 로그인해도 같은 403 이 나 「다시 로그인」이 끝없이 되풀이된다.
          if (refreshed || (e.status !== 401 && e.status !== 403)) throw e;
          last = e;
        }
      }
    }
    // 재발급까지 실패 — 이 브라우저의 로그인을 지운다(다시 로그인해야 한다)
    clear();
    me = null;
    render();
    throw last;
  }

  window.bfAuth = { ensureLogin, authedFetch, me: () => me };
})();
