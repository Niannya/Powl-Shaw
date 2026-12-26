(function () {
  var DB_NAME = "powlshaw-offline-reading-v1";
  var STORE_NAME = "entries";
  var ACCOUNT_SCOPE_KEY = "ps:client-account-scope:v1";
  var THEME_KEY = "ps-theme";
  var listView = document.getElementById("list-view");
  var readerView = document.getElementById("reader-view");
  var emptyBox = document.getElementById("empty-box");
  var entryList = document.getElementById("entry-list");
  var rMeta = document.getElementById("r-meta");
  var rTitle = document.getElementById("r-title");
  var rSub = document.getElementById("r-sub");
  var rBody = document.getElementById("r-body");
  var fontSize = 16;

  try {
    var paper = localStorage.getItem("ps-paper");
    if (["washi", "porcelain", "dawn", "gallery"].includes(paper)) {
      document.documentElement.setAttribute("data-paper", paper);
    }
    var t = localStorage.getItem(THEME_KEY);
    if (t === "dark" || t === "light") document.documentElement.setAttribute("data-theme", t);
  } catch {
    // Ignore storage restrictions
  }

  var toggleThemeBtn = document.getElementById("toggle-theme");
  if (toggleThemeBtn) {
    toggleThemeBtn.addEventListener("click", function () {
      var cur = document.documentElement.getAttribute("data-theme");
      var dark =
        cur === "dark" || (!cur && window.matchMedia("(prefers-color-scheme: dark)").matches);
      var next = dark ? "light" : "dark";
      document.documentElement.setAttribute("data-theme", next);
      try {
        localStorage.setItem(THEME_KEY, next);
      } catch {
        // Ignore storage restrictions
      }
    });
  }

  var retryBtn = document.getElementById("retry-net");
  if (retryBtn) {
    retryBtn.addEventListener("click", function () {
      window.location.reload();
    });
  }
  var backBtn = document.getElementById("back-btn");
  if (backBtn) {
    backBtn.addEventListener("click", function () {
      if (readerView) readerView.classList.add("hidden");
      if (listView) listView.classList.remove("hidden");
    });
  }
  var fontDec = document.getElementById("font-dec");
  if (fontDec) {
    fontDec.addEventListener("click", function () {
      fontSize = Math.max(13, fontSize - 1);
      document.documentElement.style.setProperty("--reader-size", fontSize + "px");
    });
  }
  var fontInc = document.getElementById("font-inc");
  if (fontInc) {
    fontInc.addEventListener("click", function () {
      fontSize = Math.min(22, fontSize + 1);
      document.documentElement.style.setProperty("--reader-size", fontSize + "px");
    });
  }

  function currentScope() {
    if (!/(?:^|;\s*)ps_logged_in=1(?:;|$)/.test(document.cookie || "")) return null;
    try {
      var s = localStorage.getItem(ACCOUNT_SCOPE_KEY);
      return s && /^[a-f0-9]{16}$/.test(s) ? s : null;
    } catch {
      return null;
    }
  }

  function isVisible(entry, scope) {
    // Conservative default (`P1-A`): untagged legacy entries stay hidden until re-authorized.
    if (entry.accessScope === "public") return true;
    return Boolean(scope && entry.ownerScope === scope);
  }

  function sanitizeHtmlToFragment(html) {
    var tpl = document.createElement("template");
    tpl.innerHTML = String(html || "");
    var blocked = tpl.content.querySelectorAll("script,style,iframe,object,embed,link,meta");
    for (var i = 0; i < blocked.length; i++) blocked[i].remove();
    var all = tpl.content.querySelectorAll("*");
    for (var j = 0; j < all.length; j++) {
      var attrs = Array.prototype.slice.call(all[j].attributes || []);
      for (var k = 0; k < attrs.length; k++) {
        var name = attrs[k].name.toLowerCase();
        var val = String(attrs[k].value || "")
          .trim()
          .toLowerCase();
        if (
          name.indexOf("on") === 0 ||
          ((name === "href" || name === "src") && val.indexOf("javascript:") === 0)
        ) {
          all[j].removeAttribute(attrs[k].name);
        }
      }
    }
    tpl.content.querySelectorAll(".ps-block-heimu").forEach(function (node) {
      node.setAttribute("tabindex", "0");
      node.setAttribute("role", "button");
      node.setAttribute("data-revealed", "false");
      node.setAttribute("aria-expanded", "false");
      function toggle() {
        var next = node.getAttribute("data-revealed") === "true" ? "false" : "true";
        node.setAttribute("data-revealed", next);
        node.setAttribute("aria-expanded", next);
      }
      node.addEventListener("click", toggle);
      node.addEventListener("keydown", function (event) {
        if (event.key !== "Enter" && event.key !== " ") return;
        event.preventDefault();
        toggle();
      });
    });
    return tpl.content;
  }

  function render(entries) {
    if (!entryList || !emptyBox) return;
    entryList.textContent = "";
    if (!entries.length) {
      emptyBox.classList.remove("hidden");
      entryList.classList.add("hidden");
      return;
    }
    emptyBox.classList.add("hidden");
    entryList.classList.remove("hidden");
    entries.sort(function (a, b) {
      if (Boolean(a.pinned) !== Boolean(b.pinned)) return a.pinned ? -1 : 1;
      return (b.updatedAt || 0) - (a.updatedAt || 0);
    });
    entries.forEach(function (entry) {
      var row = document.createElement("div");
      row.className = "item";
      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "item-btn";
      var title = document.createElement("div");
      title.className = "item-title";
      title.textContent = entry.title || "未命名作品";
      var meta = document.createElement("div");
      meta.className = "item-meta ui";
      meta.textContent =
        (entry.pinned ? "[已钉选] " : "") +
        (entry.authorLabel || "") +
        (entry.subtitle ? " · " + entry.subtitle : "");
      btn.appendChild(title);
      btn.appendChild(meta);
      btn.addEventListener("click", function () {
        if (!isVisible(entry, currentScope())) return;
        if (rMeta) rMeta.textContent = entry.authorLabel || "";
        if (rTitle) rTitle.textContent = entry.title || "";
        if (rSub) {
          rSub.textContent = entry.subtitle || "";
          rSub.style.display = entry.subtitle ? "" : "none";
        }
        if (rBody) {
          rBody.textContent = "";
          rBody.appendChild(sanitizeHtmlToFragment(entry.contentHtml));
        }
        if (listView) listView.classList.add("hidden");
        if (readerView) readerView.classList.remove("hidden");
        window.scrollTo(0, 0);
      });
      row.appendChild(btn);
      entryList.appendChild(row);
    });
  }

  if (typeof indexedDB === "undefined") {
    render([]);
    return;
  }
  try {
    var req = indexedDB.open(DB_NAME, 1);
    req.onsuccess = function () {
      var db = req.result;
      if (!db.objectStoreNames.contains(STORE_NAME)) {
        db.close();
        render([]);
        return;
      }
      var tx = db.transaction(STORE_NAME, "readonly");
      var getAll = tx.objectStore(STORE_NAME).getAll();
      getAll.onsuccess = function () {
        var scope = currentScope();
        var list = (Array.isArray(getAll.result) ? getAll.result : []).filter(function (item) {
          return item && typeof item.key === "string" && isVisible(item, scope);
        });
        render(list);
        db.close();
      };
      getAll.onerror = function () {
        db.close();
        render([]);
      };
    };
    req.onerror = function () {
      render([]);
    };
  } catch {
    render([]);
  }
})();
