(function (global) {
  const PUSH_DELAY_MS = 900;
  let app = null;
  let auth = null;
  let db = null;
  let currentUser = null;
  let pushTimer = 0;
  let ready = false;
  let hooks = {
    getState: function () {
      return { ratings: {}, watchlist: {}, avoid: {} };
    },
    setState: function () {},
    onChange: function () {},
  };

  function configReady() {
    const cfg = global.TASTE_FIREBASE_CONFIG || {};
    return !!(cfg.apiKey && cfg.projectId && cfg.appId && cfg.authDomain);
  }

  function init() {
    if (ready) return ready;
    if (!configReady()) return false;
    if (!global.firebase) {
      console.warn("TasteAuth: Firebase SDK not loaded");
      return false;
    }
    try {
      app = firebase.apps.length ? firebase.app() : firebase.initializeApp(global.TASTE_FIREBASE_CONFIG);
      auth = firebase.auth();
      db = firebase.firestore();
      ready = true;
      auth.onAuthStateChanged(function (user) {
        currentUser = user;
        renderChrome();
        if (user) pullAndMerge();
        else hooks.onChange();
      });
      return true;
    } catch (err) {
      console.error("TasteAuth init failed", err);
      return false;
    }
  }

  function userDoc() {
    if (!db || !currentUser) return null;
    return db.collection("users").doc(currentUser.uid);
  }

  function mergeByAt(localMap, remoteMap) {
    const out = {};
    const local = localMap || {};
    const remote = remoteMap || {};
    const keys = {};
    Object.keys(local).forEach(function (k) {
      keys[k] = true;
    });
    Object.keys(remote).forEach(function (k) {
      keys[k] = true;
    });
    Object.keys(keys).forEach(function (k) {
      const a = local[k];
      const b = remote[k];
      if (a && b) out[k] = (a.at || 0) >= (b.at || 0) ? a : b;
      else out[k] = a || b;
    });
    return out;
  }

  function pullAndMerge() {
    const ref = userDoc();
    if (!ref) return Promise.resolve();
    return ref
      .get()
      .then(function (snap) {
        const data = snap.exists ? snap.data() : {};
        const local = hooks.getState() || { ratings: {}, watchlist: {}, avoid: {} };
        const ratings = mergeByAt(local.ratings || {}, data.ratings || {});
        const watchlist = mergeByAt(local.watchlist || {}, data.watchlist || {});
        const avoid = mergeByAt(local.avoid || {}, data.avoid || {});
        Object.keys(watchlist).forEach(function (k) {
          if (ratings[k] || avoid[k]) delete watchlist[k];
        });
        hooks.setState({ ratings: ratings, watchlist: watchlist, avoid: avoid });
        return pushNow();
      })
      .then(function () {
        hooks.onChange();
      })
      .catch(function (err) {
        console.error("TasteAuth pull failed", err);
      });
  }

  function pushNow() {
    const ref = userDoc();
    if (!ref || !currentUser) return Promise.resolve();
    const state = hooks.getState() || { ratings: {}, watchlist: {}, avoid: {} };
    return ref.set(
      {
        uid: currentUser.uid,
        displayName: currentUser.displayName || "",
        photoURL: currentUser.photoURL || "",
        email: currentUser.email || "",
        updatedAt: Date.now(),
        ratings: state.ratings || {},
        watchlist: state.watchlist || {},
        avoid: state.avoid || {},
        share: true,
      },
      { merge: true }
    );
  }

  function schedulePush() {
    if (!currentUser) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(function () {
      pushNow().catch(function (err) {
        console.error("TasteAuth push failed", err);
      });
    }, PUSH_DELAY_MS);
  }

  function signIn() {
    if (!init()) {
      alert(
        "Google sign-in is not configured yet.\n\nOpen taste-firebase-config.js and paste your Firebase web config (see comments in that file)."
      );
      return;
    }
    const provider = new firebase.auth.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: "select_account" });
    auth.signInWithPopup(provider).catch(function (err) {
      console.error(err);
      alert(err.message || "Sign-in failed");
    });
  }

  function signOut() {
    if (!auth) return;
    auth.signOut().catch(function (err) {
      console.error(err);
    });
  }

  function copyShareLink() {
    if (!currentUser) return;
    const url = new URL(location.href);
    url.pathname = url.pathname.replace(/[^/]+$/, "taste-list.html");
    if (!/taste-list\.html$/.test(url.pathname)) {
      url.pathname = url.pathname.replace(/\/?$/, "/") + "taste-list.html";
    }
    url.search = "?u=" + encodeURIComponent(currentUser.uid);
    url.hash = "";
    const link = url.toString();
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(link).then(
        function () {
          alert("Share link copied.");
        },
        function () {
          prompt("Copy share link:", link);
        }
      );
    } else {
      prompt("Copy share link:", link);
    }
  }

  function loadSharedUser(uid) {
    if (!init() || !db || !uid) return Promise.resolve(null);
    return db
      .collection("users")
      .doc(uid)
      .get()
      .then(function (snap) {
        if (!snap.exists) return null;
        const data = snap.data() || {};
        if (data.share === false) return null;
        return data;
      });
  }

  function renderChrome() {
    const root = document.getElementById("taste-auth");
    if (!root) return;
    root.innerHTML = "";
    root.className = "taste-auth";

    if (!configReady()) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "taste-auth-btn is-muted";
      btn.textContent = "Sign in with Google";
      btn.title = "Add Firebase config in taste-firebase-config.js";
      btn.addEventListener("click", signIn);
      root.append(btn);
      return;
    }

    if (!currentUser) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "taste-auth-btn";
      btn.textContent = "Sign in with Google";
      btn.addEventListener("click", signIn);
      root.append(btn);
      return;
    }

    if (currentUser.photoURL) {
      const img = document.createElement("img");
      img.className = "taste-auth-avatar";
      img.src = currentUser.photoURL;
      img.alt = "";
      root.append(img);
    }
    const name = document.createElement("span");
    name.className = "taste-auth-name";
    name.textContent = currentUser.displayName || "Signed in";
    root.append(name);

    const share = document.createElement("button");
    share.type = "button";
    share.className = "taste-auth-btn ghost";
    share.textContent = "Share list";
    share.addEventListener("click", copyShareLink);
    root.append(share);

    const out = document.createElement("button");
    out.type = "button";
    out.className = "taste-auth-btn ghost";
    out.textContent = "Sign out";
    out.addEventListener("click", signOut);
    root.append(out);
  }

  function mount(options) {
    hooks = Object.assign(hooks, options || {});
    init();
    renderChrome();
  }

  global.TasteAuth = {
    mount: mount,
    schedulePush: schedulePush,
    pushNow: pushNow,
    loadSharedUser: loadSharedUser,
    currentUser: function () {
      return currentUser;
    },
    configured: configReady,
  };
})(window);
