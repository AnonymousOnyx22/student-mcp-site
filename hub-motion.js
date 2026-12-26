/* Student MCP motion: hero entrance, looping terminal preview, staggered scroll
   reveals, spotlight + gentle tilt, number count-up, sliding LMS tab pill, tool
   filters, copy-button check morph, arrow nudges. Vanilla JS, no dependencies.
   Everything is skipped or shown instantly under prefers-reduced-motion. */
(function () {
  "use strict";
  var doc = document;
  var root = doc.documentElement;
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var finePointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  var hasIO = "IntersectionObserver" in window;
  function all(sel, ctx) { return Array.prototype.slice.call((ctx || doc).querySelectorAll(sel)); }

  /* ---------- Hero entrance (staggered) ---------- */
  var heroBits = [];
  var crumbs = doc.querySelector(".crumbs");
  if (crumbs) heroBits.push(crumbs);
  var heroMain = doc.querySelector(".hero-main, .page-hero");
  if (heroMain) {
    [".kicker", "h1", ".lede", ".cta-row", ".trust"].forEach(function (sel) {
      var el = heroMain.querySelector(sel);
      if (el) heroBits.push(el);
    });
  }
  heroBits.forEach(function (el, i) {
    el.classList.add("hm-enter");
    el.style.setProperty("--hm-d", (40 + i * 100) + "ms");
  });
  var side = doc.querySelector(".hero-side");
  if (side) {
    side.classList.add("hm-enter");
    side.style.setProperty("--hm-d", "320ms");
  }
  requestAnimationFrame(function () {
    requestAnimationFrame(function () { root.classList.add("hm-loaded"); });
  });

  /* ---------- Arrow nudges on buttons ---------- */
  all(".btn").forEach(function (b) {
    if (b.querySelector(".hm-arr") || b.classList.contains("small") || b.classList.contains("copy")) return;
    var txt = b.textContent.trim();
    if (/→$/.test(txt)) return;
    var arr = doc.createElement("span");
    arr.className = "hm-arr";
    arr.setAttribute("aria-hidden", "true");
    arr.textContent = "→";
    b.appendChild(arr);
  });

  /* ---------- Hero terminal preview: types a question, shows tool calls, reveals deadlines ---------- */
  var chatTile = doc.querySelector(".chat-tile");
  if (chatTile && !reduce) {
    var scenes = [
      {
        q: "What do I have due before Friday?",
        tools: ["brightspace: due dates", "canvas: assignments"],
        title: "Three things due before Friday",
        rows: [["Lab 4 report", "handed in", true], ["Essay draft", "Thu 11:59 PM", false], ["Quiz 6", "Fri 9:00 AM", false]]
      },
      {
        q: "What do I need on the final to keep an A-?",
        tools: ["brightspace: grades", "gpa-calculator: final grade"],
        title: "You need 74% on the final",
        rows: [["Current grade", "86%", false], ["Final is worth", "30%", false], ["Target", "A- (80%)", false]]
      },
      {
        q: "Make me a study plan for next week's midterms.",
        tools: ["canvas: assignments", "study-planner: schedule"],
        title: "Study plan for next week",
        rows: [["Mon: Stats ch. 5–6", "2 h", false], ["Wed: Practice midterm", "1.5 h", false], ["Thu: Bio review", "2 h", false]]
      }
    ];
    var timers = [];
    var running = false;
    var visible = true;
    var sceneIdx = 0;
    function later(fn, ms) { timers.push(setTimeout(fn, ms)); }

    var stage = doc.createElement("div");
    stage.className = "hm-chat";
    stage.setAttribute("aria-hidden", "true");
    chatTile.classList.add("hm-chat-live");
    chatTile.appendChild(stage);

    function playScene() {
      if (!running) return;
      var s = scenes[sceneIdx % scenes.length];
      sceneIdx++;
      stage.innerHTML = "";
      stage.classList.remove("hm-chat-out");

      var you = doc.createElement("div");
      you.className = "bubble you hm-pop";
      var typed = doc.createElement("span");
      var caret = doc.createElement("span");
      caret.className = "hm-caret";
      you.appendChild(typed); you.appendChild(caret);
      stage.appendChild(you);

      var t = 400;
      for (var i = 1; i <= s.q.length; i++) {
        (function (n) { later(function () { typed.textContent = s.q.slice(0, n); }, t + n * 34); })(i);
      }
      t += s.q.length * 34 + 300;
      later(function () { caret.remove(); }, t);

      var tools = doc.createElement("div");
      tools.className = "hm-tools";
      stage.appendChild(tools);
      s.tools.forEach(function (name) {
        t += 420;
        later(function () {
          var pill = doc.createElement("span");
          pill.className = "hm-tool hm-pop";
          var sp = doc.createElement("i"); sp.className = "hm-spin";
          var tx = doc.createElement("span"); tx.textContent = name;
          pill.appendChild(sp); pill.appendChild(tx);
          tools.appendChild(pill);
        }, t);
      });

      t += 800;
      later(function () {
        tools.querySelectorAll(".hm-spin").forEach(function (sp) { sp.classList.add("hm-check"); });
        var ai = doc.createElement("div");
        ai.className = "bubble ai hm-pop";
        var b = doc.createElement("b");
        b.textContent = s.title;
        var ul = doc.createElement("ul");
        ai.appendChild(b); ai.appendChild(ul);
        stage.appendChild(ai);
        s.rows.forEach(function (r, k) {
          later(function () {
            var li = doc.createElement("li");
            li.className = "hm-row-in" + (r[2] ? " done" : "");
            var rb = doc.createElement("b"); rb.textContent = r[0];
            var rs = doc.createElement("span"); rs.textContent = r[1];
            li.appendChild(rb); li.appendChild(rs);
            ul.appendChild(li);
          }, 240 + k * 280);
        });
      }, t);

      t += 240 + s.rows.length * 280 + 4200;
      later(function () { stage.classList.add("hm-chat-out"); }, t);
      later(playScene, t + 520);
    }
    function start() {
      if (running || !visible || doc.hidden) return;
      running = true;
      if (sceneIdx > 0) sceneIdx--;
      playScene();
    }
    function stop() { running = false; timers.forEach(clearTimeout); timers = []; }
    if (hasIO) {
      new IntersectionObserver(function (entries) {
        visible = entries[0].isIntersecting;
        if (visible) start(); else stop();
      }, { threshold: 0.15 }).observe(chatTile);
    } else start();
    doc.addEventListener("visibilitychange", function () { if (doc.hidden) stop(); else start(); });
  }

  /* ---------- Staggered scroll reveals ---------- */
  var revealSel = "main section, .final, .sec-head, .card, .step, .metric, .plan, .bars, .apps, .picker, details, form.waitlist, .group-label, .cmp-wrap, .filters";
  var revealEls = all(revealSel);
  revealEls.forEach(function (el) { el.classList.add("hm-reveal"); });
  [".grid", ".metrics", ".steps3", ".plans", ".apps"].forEach(function (g) {
    all(g).forEach(function (parent) {
      all(":scope > *", parent).forEach(function (child, i) {
        if (child.classList.contains("hm-reveal")) child.style.setProperty("--hm-d", Math.min(i, 9) * 65 + "ms");
      });
    });
  });
  all("details").forEach(function (d, i) { d.style.setProperty("--hm-d", (i % 8) * 50 + "ms"); });

  if (reduce || !hasIO) {
    revealEls.forEach(function (el) { el.classList.add("hm-in"); });
  } else {
    root.classList.add("hm-anim");
    var rio = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (e.isIntersecting) { e.target.classList.add("hm-in"); rio.unobserve(e.target); }
      });
    }, { rootMargin: "0px 0px -6% 0px", threshold: 0.06 });
    revealEls.forEach(function (el) { rio.observe(el); });
    setTimeout(function () {
      revealEls.forEach(function (el) {
        var r = el.getBoundingClientRect();
        if (r.top < window.innerHeight) el.classList.add("hm-in");
      });
    }, 2500);
  }

  /* ---------- Spotlight + gentle tilt on hover ---------- */
  var spotSel = ".card, .lms-mini a, .plan, .chat-tile, .panel";
  all(spotSel).forEach(function (el) { el.classList.add("hm-spot"); });
  if (!reduce && finePointer) {
    all(".card, .lms-mini a, .plan").forEach(function (el) { el.classList.add("hm-tilt"); });
    var queued = false, lastEvt = null;
    doc.addEventListener("pointermove", function (e) {
      lastEvt = e;
      if (queued) return;
      queued = true;
      requestAnimationFrame(function () {
        queued = false;
        var ev = lastEvt;
        var el = ev.target && ev.target.closest ? ev.target.closest(".hm-spot") : null;
        if (!el) return;
        var r = el.getBoundingClientRect();
        var x = ev.clientX - r.left, y = ev.clientY - r.top;
        el.style.setProperty("--hm-x", x.toFixed(1) + "px");
        el.style.setProperty("--hm-y", y.toFixed(1) + "px");
        if (el.classList.contains("hm-tilt")) {
          el.style.setProperty("--hm-rx", (((y / r.height) - 0.5) * -5).toFixed(2) + "deg");
          el.style.setProperty("--hm-ry", (((x / r.width) - 0.5) * 5).toFixed(2) + "deg");
        }
      });
    }, { passive: true });
    doc.addEventListener("pointerout", function (e) {
      var el = e.target && e.target.closest ? e.target.closest(".hm-tilt") : null;
      if (!el || (e.relatedTarget && el.contains(e.relatedTarget))) return;
      el.style.setProperty("--hm-rx", "0deg");
      el.style.setProperty("--hm-ry", "0deg");
    }, { passive: true });
  }

  /* ---------- Number count-up ---------- */
  var metrics = all(".metric b");
  if (metrics.length && !reduce && hasIO) {
    var mio = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) {
        if (!e.isIntersecting) return;
        mio.unobserve(e.target);
        var el = e.target;
        var raw = el.textContent.trim();
        var m = raw.match(/^([^\d]*)(\d+)(.*)$/);
        if (!m) return;
        var target = parseInt(m[2], 10), t0 = null, dur = 1300;
        (function frame(ts) {
          if (t0 === null) t0 = ts;
          var p = Math.min(1, (ts - t0) / dur);
          var eased = 1 - Math.pow(1 - p, 3);
          el.textContent = m[1] + Math.round(target * eased) + m[3];
          if (p < 1) requestAnimationFrame(frame); else el.textContent = raw;
        })(performance.now());
      });
    }, { threshold: 0.5 });
    metrics.forEach(function (el) { mio.observe(el); });
  }

  /* ---------- Bars grow in ---------- */
  var bars = doc.querySelector(".bars");
  if (bars && !reduce && hasIO) {
    bars.classList.add("hm-bars");
    var bio = new IntersectionObserver(function (entries) {
      if (entries[0].isIntersecting) { bars.classList.add("hm-bars-in"); bio.disconnect(); }
    }, { threshold: 0.3 });
    bio.observe(bars);
  }

  /* ---------- LMS picker: sliding tab pill + panel crossfade ---------- */
  var picker = doc.querySelector("[data-lms-picker]");
  if (picker) {
    var tabsWrap = picker.querySelector(".lms-tabs");
    var tabs = all("[data-lms]", picker);
    if (tabsWrap && tabs.length) {
      var ind = doc.createElement("span");
      ind.className = "hm-tab-ind";
      ind.setAttribute("aria-hidden", "true");
      tabsWrap.insertBefore(ind, tabsWrap.firstChild);
      var moveInd = function (animate) {
        var sel = tabsWrap.querySelector('[data-lms][aria-selected="true"]') || tabs[0];
        if (!animate) ind.style.transition = "none";
        ind.style.width = sel.offsetWidth + "px";
        ind.style.height = sel.offsetHeight + "px";
        ind.style.transform = "translate(" + sel.offsetLeft + "px," + sel.offsetTop + "px)";
        if (!animate) { void ind.offsetWidth; ind.style.transition = ""; }
      };
      moveInd(false);
      tabsWrap.classList.add("hm-tabs-ready");
      var onChange = function () { setTimeout(function () { moveInd(true); }, 0); };
      tabs.forEach(function (b) {
        b.addEventListener("click", onChange);
        b.addEventListener("keydown", onChange);
      });
      all("[data-lms-jump]").forEach(function (a) { a.addEventListener("click", onChange); });
      window.addEventListener("resize", function () { moveInd(false); });
      window.addEventListener("hashchange", onChange);
      if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { moveInd(false); });

      if (!reduce && "MutationObserver" in window) {
        var mo = new MutationObserver(function (muts) {
          muts.forEach(function (m) {
            var p = m.target;
            if (!p.hidden) {
              p.classList.remove("hm-panel-in");
              void p.offsetWidth;
              p.classList.add("hm-panel-in");
            }
          });
        });
        all("[data-lms-panel]", picker).forEach(function (p) { mo.observe(p, { attributes: true, attributeFilter: ["hidden"] }); });
      }
    }
  }

  /* ---------- Tool grid category filters ---------- */
  all("[data-filters]").forEach(function (bar) {
    var scope = doc.querySelector(bar.getAttribute("data-filters")) || doc;
    var buttons = all("button[data-filter]", bar);
    var cards = all(".card", scope);
    var labels = all(".group-label", scope);
    if (!buttons.length || !cards.length) return;
    var ind = doc.createElement("span");
    ind.className = "hm-filter-ind";
    ind.setAttribute("aria-hidden", "true");
    bar.insertBefore(ind, bar.firstChild);
    function moveFilter(btn, animate) {
      if (!animate) ind.style.transition = "none";
      ind.style.width = btn.offsetWidth + "px";
      ind.style.height = btn.offsetHeight + "px";
      ind.style.transform = "translate(" + btn.offsetLeft + "px," + btn.offsetTop + "px)";
      if (!animate) { void ind.offsetWidth; ind.style.transition = ""; }
    }
    function apply(kind, animate) {
      var n = 0;
      cards.forEach(function (c) {
        var tag = c.querySelector(".tag");
        var isLms = tag && tag.classList.contains("lms");
        var show = kind === "all" || (kind === "lms" && isLms) || (kind === "study" && !isLms);
        c.classList.remove("hm-filter-in");
        c.classList.toggle("hm-hide", !show);
        if (show && animate && !reduce) {
          c.style.setProperty("--hm-fd", Math.min(n, 10) * 40 + "ms");
          void c.offsetWidth;
          c.classList.add("hm-filter-in");
        }
        if (show) n++;
      });
      labels.forEach(function (l) { l.hidden = kind !== "all"; });
    }
    buttons.forEach(function (b) {
      b.addEventListener("click", function () {
        buttons.forEach(function (o) { o.setAttribute("aria-pressed", o === b ? "true" : "false"); });
        moveFilter(b, true);
        apply(b.getAttribute("data-filter"), true);
      });
    });
    var initial = bar.querySelector('[aria-pressed="true"]') || buttons[0];
    moveFilter(initial, false);
    window.addEventListener("resize", function () { moveFilter(bar.querySelector('[aria-pressed="true"]') || buttons[0], false); });
    if (doc.fonts && doc.fonts.ready) doc.fonts.ready.then(function () { moveFilter(bar.querySelector('[aria-pressed="true"]') || buttons[0], false); });
  });

  /* ---------- Copy buttons: pop + checkmark ---------- */
  all("[data-copy]").forEach(function (btn) {
    var ck = doc.createElement("i");
    ck.className = "hm-copy-check";
    ck.setAttribute("aria-hidden", "true");
    btn.appendChild(ck);
    btn.addEventListener("click", function () {
      setTimeout(function () {
        if (!btn.classList.contains("copied") || reduce) return;
        btn.classList.remove("hm-pop-copy");
        void btn.offsetWidth;
        btn.classList.add("hm-pop-copy");
      }, 40);
    });
  });

  all(".btn.primary, .nav nav a.cta").forEach(function (b) { b.classList.add("hm-shine"); });

  /* ---------- Nav border on scroll ---------- */
  var nav = doc.querySelector(".nav");
  if (nav) {
    var onScroll = function () { nav.classList.toggle("hm-scrolled", window.scrollY > 8); };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
  }
})();
