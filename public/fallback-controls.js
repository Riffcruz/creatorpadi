(() => {
  const ready = () => new Promise((resolve) => {
    if (document.readyState !== "loading") resolve();
    else document.addEventListener("DOMContentLoaded", resolve, { once: true });
  });

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const action = (name) => document.querySelector(`[data-action="${name}"]`);
  const stat = (name) => document.querySelector(`[data-stat="${name}"] strong`);
  const wordCount = () => (document.querySelector(".content")?.textContent || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean).length || 1;

  ready().then(() => {
    setTimeout(() => {
      if (window.__PROMPTER_REACT_READY || window.__PROMPTER_FALLBACK_READY) return;
      window.__PROMPTER_FALLBACK_READY = true;

      const viewport = document.querySelector(".viewport");
      const content = document.querySelector(".content");
      const playButton = action("toggle-run");
      const wpmEl = stat("wpm");
      const etaEl = stat("eta");
      const progressEl = stat("progress");
      const status = document.querySelector(".voiceHud strong");
      const detail = document.querySelector(".voiceHud span");

      if (!viewport || !content || !playButton) return;

      let running = false;
      let lastFrame = 0;
      let timer = null;
      let wpm = Number(wpmEl?.textContent) || 140;
      let font = Number(getComputedStyle(document.documentElement).getPropertyValue("--font").replace("px", "")) || 48;
      let pxPerWord = 2;

      const compute = () => {
        pxPerWord = Math.max(0.75, (viewport.scrollHeight - viewport.clientHeight) / wordCount());
      };

      const duration = (seconds) => {
        const rounded = Math.max(0, Math.round(seconds));
        return `${Math.floor(rounded / 60)}:${String(rounded % 60).padStart(2, "0")}`;
      };

      const updateStats = () => {
        const maxScroll = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
        const progress = clamp(viewport.scrollTop / maxScroll, 0, 1);
        const remaining = Math.round(wordCount() * (1 - progress));
        if (wpmEl) wpmEl.textContent = String(Math.round(wpm));
        if (etaEl) etaEl.textContent = duration((remaining / Math.max(1, wpm)) * 60);
        if (progressEl) progressEl.textContent = `${Math.round(progress * 100)}%`;
      };

      const tick = () => {
        if (!running) return;
        const now = Date.now();
        if (!lastFrame) lastFrame = now;
        const delta = Math.min(0.08, (now - lastFrame) / 1000);
        lastFrame = now;
        viewport.scrollTop += (wpm / 60) * pxPerWord * delta;
        updateStats();

        if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2) {
          running = false;
          playButton.textContent = "Start Reading";
          clearInterval(timer);
          timer = null;
          return;
        }
      };

      const start = () => {
        compute();
        running = true;
        lastFrame = 0;
        playButton.textContent = "Pause";
        clearInterval(timer);
        timer = setInterval(tick, 33);
      };

      const stop = () => {
        running = false;
        lastFrame = 0;
        clearInterval(timer);
        timer = null;
        playButton.textContent = "Start Reading";
      };

      action("manual")?.classList.add("active");
      if (status) status.textContent = "Manual";
      if (detail) detail.textContent = "Fallback controls active";

      playButton.addEventListener("click", () => running ? stop() : start());
      action("top")?.addEventListener("click", () => {
        stop();
        viewport.scrollTo({ top: 0, behavior: "smooth" });
        updateStats();
      });
      action("slower")?.addEventListener("click", () => {
        wpm = clamp(wpm - 8, 60, 280);
        updateStats();
      });
      action("faster")?.addEventListener("click", () => {
        wpm = clamp(wpm + 8, 60, 280);
        updateStats();
      });
      action("smaller")?.addEventListener("click", () => {
        font = clamp(font - 2, 28, 96);
        document.documentElement.style.setProperty("--font", `${font}px`);
        compute();
      });
      action("bigger")?.addEventListener("click", () => {
        font = clamp(font + 2, 28, 96);
        document.documentElement.style.setProperty("--font", `${font}px`);
        compute();
      });
      action("mirror")?.addEventListener("click", (event) => {
        document.body.classList.toggle("mirror");
        event.currentTarget.classList.toggle("active");
      });
      action("fullscreen")?.addEventListener("click", () => {
        if (document.fullscreenElement) document.exitFullscreen?.();
        else document.documentElement.requestFullscreen?.();
      });
      action("settings")?.addEventListener("click", () => {
        stop();
        const existing = document.querySelector("[data-fallback-settings]");
        if (existing) {
          existing.remove();
          return;
        }

        const sheet = document.createElement("section");
        sheet.className = "sheet";
        sheet.dataset.fallbackSettings = "true";
        sheet.innerHTML = `
          <div class="panel">
            <div class="panelHead">
              <div>
                <h1>Settings</h1>
                <p>Manual fallback controls</p>
              </div>
              <button class="ghostBtn" type="button" data-close-fallback>Close</button>
            </div>
            <div class="controlGrid">
              <label class="control">
                <span class="controlTop"><span>Base speed</span><strong><span data-fallback-wpm>${Math.round(wpm)}</span> WPM</strong></span>
                <input data-fallback-speed type="range" min="60" max="280" value="${Math.round(wpm)}" />
              </label>
              <label class="control">
                <span class="controlTop"><span>Font size</span><strong><span data-fallback-font>${Math.round(font)}</span>px</strong></span>
                <input data-fallback-font-input type="range" min="28" max="96" value="${Math.round(font)}" />
              </label>
              <label class="control">
                <span class="controlTop"><span>Voice sensitivity</span><strong>45%</strong></span>
                <input type="range" min="15" max="90" value="45" disabled />
              </label>
              <label class="control">
                <span class="controlTop"><span>Silence hold</span><strong>550ms</strong></span>
                <input type="range" min="250" max="1800" value="550" disabled />
              </label>
            </div>
            <div class="transcriptBox">Voice settings become active after React and RealtimeSTT load. Manual speed and text size work now.</div>
          </div>
        `;
        document.body.append(sheet);
        sheet.querySelector("[data-close-fallback]")?.addEventListener("click", () => sheet.remove());
        sheet.addEventListener("click", (event) => {
          if (event.target === sheet) sheet.remove();
        });
        sheet.querySelector("[data-fallback-speed]")?.addEventListener("input", (event) => {
          wpm = Number(event.target.value);
          sheet.querySelector("[data-fallback-wpm]").textContent = String(Math.round(wpm));
          updateStats();
        });
        sheet.querySelector("[data-fallback-font-input]")?.addEventListener("input", (event) => {
          font = Number(event.target.value);
          sheet.querySelector("[data-fallback-font]").textContent = String(Math.round(font));
          document.documentElement.style.setProperty("--font", `${font}px`);
          compute();
        });
      });
      action("script")?.addEventListener("click", () => {
        alert("Script editor needs React to load. The reading controls are active in fallback mode.");
      });
      action("follow-voice")?.addEventListener("click", () => {
        if (status) status.textContent = "Voice unavailable";
        if (detail) detail.textContent = "Manual fallback is active";
      });

      compute();
      updateStats();
    }, 1200);
  });
})();
