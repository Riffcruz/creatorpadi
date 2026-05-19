"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  buildScriptIndex,
  countWords,
  defaultText,
  findParagraphRange,
  matchTranscriptToScript,
  parseBlocks,
  splitInlineSegments
} from "@/lib/scriptTools";

const STORAGE_KEY = "creator_prompter_studio_next_v1";
const MIN_WPM = 60;
const MAX_WPM = 280;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function formatDuration(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "0:00";
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${minutes}:${String(secs).padStart(2, "0")}`;
}

export default function PrompterPage() {
  const [script, setScript] = useState(defaultText);
  const [draftScript, setDraftScript] = useState(defaultText);
  const [running, setRunning] = useState(false);
  const [voiceOn, setVoiceOn] = useState(false);
  const [panelOpen, setPanelOpen] = useState(false);
  const [dockOpen, setDockOpen] = useState(false);
  const [tab, setTab] = useState("script");
  const [wpm, setWpm] = useState(140);
  const [smartWpm, setSmartWpm] = useState(140);
  const [font, setFont] = useState(48);
  const [lineHeight, setLineHeight] = useState(1.22);
  const [cue, setCue] = useState(48);
  const [countdownSeconds, setCountdownSeconds] = useState(3);
  const [countdown, setCountdown] = useState(0);
  const [mirror, setMirror] = useState(false);
  const [focus, setFocus] = useState(true);
  const [outline, setOutline] = useState(false);
  const [theme, setTheme] = useState("studio");
  const [activeIndex, setActiveIndex] = useState(0);
  const [progress, setProgress] = useState(0);
  const [sttStatus, setSttStatus] = useState("Voice off");
  const [heardText, setHeardText] = useState("");
  const [sttDetail, setSttDetail] = useState("Ready");
  const [sttProvider, setSttProvider] = useState("Manual");
  const [voicePhase, setVoicePhase] = useState("off");
  const [loaded, setLoaded] = useState(false);

  const viewportRef = useRef(null);
  const paragraphRefs = useRef([]);
  const recognitionRef = useRef(null);
  const rafRef = useRef(0);
  const lastFrameRef = useRef(0);
  const runningRef = useRef(false);
  const voiceRef = useRef(false);
  const smartWpmRef = useRef(140);
  const pxPerWordRef = useRef(2);
  const cursorWordRef = useRef(0);
  const lastMatchedWordRef = useRef(0);
  const lastMatchedAtRef = useRef(0);
  const activeIndexRef = useRef(0);
  const countdownTimerRef = useRef(null);

  const blocks = useMemo(() => parseBlocks(script), [script]);
  const scriptIndex = useMemo(() => buildScriptIndex(blocks), [blocks]);
  const totalWords = useMemo(() => countWords(script), [script]);
  const remainingWords = Math.max(0, Math.round(totalWords * (1 - progress)));
  const displayWpm = Math.round(voiceOn ? smartWpm : wpm);
  const eta = displayWpm > 0 ? (remainingWords / displayWpm) * 60 : 0;
  const voiceHudClass = [
    "voiceHud",
    voiceOn ? "active" : "idle",
    voicePhase,
    heardText ? "hasTranscript" : ""
  ].filter(Boolean).join(" ");

  useEffect(() => {
    window.__PROMPTER_REACT_READY = true;
    return () => {
      window.__PROMPTER_REACT_READY = false;
    };
  }, []);

  useEffect(() => {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const saved = JSON.parse(raw);
      if (saved.script) {
        setScript(saved.script);
        setDraftScript(saved.script);
      }
      if (saved.wpm) {
        setWpm(saved.wpm);
        setSmartWpm(saved.wpm);
        smartWpmRef.current = saved.wpm;
      }
      if (saved.font) setFont(saved.font);
      if (saved.lineHeight) setLineHeight(saved.lineHeight);
      if (saved.cue) setCue(saved.cue);
      if (Number.isFinite(saved.countdownSeconds)) setCountdownSeconds(saved.countdownSeconds);
      if (typeof saved.mirror === "boolean") setMirror(saved.mirror);
      if (typeof saved.focus === "boolean") setFocus(saved.focus);
      if (typeof saved.outline === "boolean") setOutline(saved.outline);
      if (saved.theme) setTheme(saved.theme);
    } catch {
      setSttDetail("Saved settings could not be loaded");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    if (!loaded) return;
    const payload = {
      script,
      wpm,
      font,
      lineHeight,
      cue,
      countdownSeconds,
      mirror,
      focus,
      outline,
      theme
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
  }, [loaded, script, wpm, font, lineHeight, cue, countdownSeconds, mirror, focus, outline, theme]);

  useEffect(() => {
    if (voiceOn) return;
    smartWpmRef.current = wpm;
    setSmartWpm(wpm);
  }, [voiceOn, wpm]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.setProperty("--font", `${font}px`);
    document.documentElement.style.setProperty("--line-height", lineHeight.toFixed(2));
    document.documentElement.style.setProperty("--cue-top", `${cue}%`);
    document.body.classList.toggle("mirror", mirror);
    document.body.classList.toggle("focus-on", focus);
    document.body.classList.toggle("show-outline", outline);
    document.body.classList.toggle("running", running);
    document.body.classList.toggle("dock-open", dockOpen);
  }, [theme, font, lineHeight, cue, mirror, focus, outline, running, dockOpen]);

  useEffect(() => {
    runningRef.current = running;
  }, [running]);

  useEffect(() => {
    voiceRef.current = voiceOn;
  }, [voiceOn]);

  const recomputePxPerWord = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const scrollable = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
    pxPerWordRef.current = Math.max(0.75, scrollable / Math.max(1, totalWords));
  }, [totalWords]);

  const updateReadingState = useCallback(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const maxScroll = Math.max(1, viewport.scrollHeight - viewport.clientHeight);
    const nextProgress = clamp(viewport.scrollTop / maxScroll, 0, 1);
    setProgress(nextProgress);

    // In voice mode, we do not auto-calculate active index from scroll position to avoid conflict
    if (voiceRef.current) return;

    const cueY = window.innerHeight * (cue / 100);
    let closest = 0;
    let bestDistance = Infinity;

    paragraphRefs.current.forEach((node, index) => {
      if (!node) return;
      const rect = node.getBoundingClientRect();
      const middle = rect.top + rect.height * 0.52;
      const distance = Math.abs(middle - cueY);
      if (distance < bestDistance) {
        bestDistance = distance;
        closest = index;
      }
    });

    activeIndexRef.current = closest;
    setActiveIndex(closest);
  }, [cue]);

  const stop = useCallback(() => {
    runningRef.current = false;
    setRunning(false);
    lastFrameRef.current = 0;
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
  }, []);

  const scrollToWord = useCallback((wordIndex, confidence = 1) => {
    const viewport = viewportRef.current;
    if (!viewport || !scriptIndex.words.length) return;
    const safeWord = clamp(wordIndex, 0, Math.max(0, scriptIndex.words.length - 1));
    const range = findParagraphRange(scriptIndex.ranges, safeWord);
    const paragraph = range ? paragraphRefs.current[range.index] : null;
    if (!paragraph) return;

    const rect = paragraph.getBoundingClientRect();
    const cueY = window.innerHeight * (cue / 100);
    const span = Math.max(1, range.end - range.start);
    const paragraphRatio = clamp((safeWord - range.start) / span, 0, 1);
    const target = clamp(
      viewport.scrollTop + rect.top + (rect.height * paragraphRatio) - cueY + 24,
      0,
      Math.max(0, viewport.scrollHeight - viewport.clientHeight)
    );

    const delta = target - viewport.scrollTop;
    if (Math.abs(delta) < 18) return;
    if (delta < -120 && confidence < 0.86) return;
    viewport.scrollTo({ top: target, behavior: "smooth" });
  }, [cue, scriptIndex]);

  const updatePace = useCallback((wordIndex) => {
    const now = performance.now();
    if (lastMatchedAtRef.current && wordIndex > lastMatchedWordRef.current) {
      const elapsedSeconds = (now - lastMatchedAtRef.current) / 1000;
      const deltaWords = wordIndex - lastMatchedWordRef.current;
      if (elapsedSeconds >= 0.35 && elapsedSeconds <= 12 && deltaWords > 0) {
        const measuredWpm = (deltaWords / elapsedSeconds) * 60;
        const target = clamp(measuredWpm, wpm * 0.65, wpm * 1.45);
        const next = clamp(smartWpmRef.current + (target - smartWpmRef.current) * 0.28, MIN_WPM, MAX_WPM);
        smartWpmRef.current = next;
        setSmartWpm(next);
      }
    }
    lastMatchedWordRef.current = Math.max(lastMatchedWordRef.current, wordIndex);
    lastMatchedAtRef.current = now;
  }, [wpm]);

  const tick = useCallback((time) => {
    if (!runningRef.current) return;
    const viewport = viewportRef.current;
    if (!viewport) return;

    if (!lastFrameRef.current) lastFrameRef.current = time;
    const dt = Math.min(0.08, (time - lastFrameRef.current) / 1000);
    lastFrameRef.current = time;

    // Only do constant scrolling if voice is off.
    if (!voiceRef.current) {
      const activeWpm = wpm;
      viewport.scrollTop += (activeWpm / 60) * pxPerWordRef.current * dt;
      updateReadingState();
    }

    if (viewport.scrollTop + viewport.clientHeight >= viewport.scrollHeight - 2) {
      stop();
      return;
    }

    rafRef.current = requestAnimationFrame(tick);
  }, [stop, updateReadingState, wpm]);

  const start = useCallback((skipCountdown = false) => {
    if (runningRef.current) return;
    // Don't use standard countdown if voice is enabled and we just want to track
    if (!skipCountdown && countdownSeconds > 0 && !voiceRef.current) {
      let remaining = countdownSeconds;
      setCountdown(remaining);
      clearInterval(countdownTimerRef.current);
      countdownTimerRef.current = setInterval(() => {
        remaining -= 1;
        if (remaining <= 0) {
          clearInterval(countdownTimerRef.current);
          setCountdown(0);
          runningRef.current = true;
          setRunning(true);
          lastFrameRef.current = 0;
          rafRef.current = requestAnimationFrame(tick);
          return;
        }
        setCountdown(remaining);
      }, 1000);
      return;
    }

    runningRef.current = true;
    setRunning(true);
    lastFrameRef.current = 0;
    rafRef.current = requestAnimationFrame(tick);
  }, [countdownSeconds, tick]);

  const toggleRun = useCallback(() => {
    if (runningRef.current) stop();
    else start(false);
  }, [start, stop]);

  const backToTop = useCallback(() => {
    stop();
    cursorWordRef.current = 0;
    lastMatchedWordRef.current = 0;
    lastMatchedAtRef.current = 0;
    activeIndexRef.current = 0;
    setActiveIndex(0);
    viewportRef.current?.scrollTo({ top: 0, behavior: "smooth" });
    setTimeout(updateReadingState, 250);
  }, [stop, updateReadingState]);

  const handleTranscript = useCallback((interimText, finalText) => {
    if (!interimText && !finalText) return;
    const text = `${finalText} ${interimText}`.trim();
    setHeardText(text);

    const progressWord = Math.round(progress * scriptIndex.words.length);
    const activeRange = scriptIndex.ranges[activeIndexRef.current];
    const match = matchTranscriptToScript(text, scriptIndex, {
      cursorWord: cursorWordRef.current,
      progressWord,
      activeRange
    });

    if (!match) {
      setSttStatus("Hearing you");
      setSttDetail("Waiting for match...");
      return;
    }

    if (match.wordIndex >= cursorWordRef.current || match.confidence > 0.88) {
      cursorWordRef.current = match.wordIndex;
    }

    updatePace(match.wordIndex);
    scrollToWord(match.wordIndex, match.confidence);
    const range = findParagraphRange(scriptIndex.ranges, match.wordIndex);
    
    // Update active index so classes apply correctly to the paragraph
    if (range) {
      setActiveIndex(range.index);
      activeIndexRef.current = range.index;
    }

    setSttStatus("Following voice");
    setVoicePhase("tracking");
    setSttDetail(`Word matched - ${Math.round(match.confidence * 100)}% confidence`);
  }, [progress, scriptIndex, scrollToWord, updatePace]);

  const stopVoice = useCallback(() => {
    setVoiceOn(false);
    setSttStatus("Voice off");
    setSttDetail("Ready");
    setSttProvider("Manual");
    setVoicePhase("off");
    setHeardText("");
    
    if (recognitionRef.current) {
      recognitionRef.current.onend = null; // prevent auto-restart
      recognitionRef.current.stop();
      recognitionRef.current = null;
    }
    stop(); // stop any running state
  }, [stop]);

  const startVoice = useCallback(() => {
    try {
      setSttStatus("Starting voice");
      setSttDetail("Requesting microphone");
      setVoicePhase("starting");
      setHeardText("");

      const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!SpeechRecognition) {
        throw new Error("Web Speech API is not supported in this browser. Please use Chrome or Safari.");
      }

      const recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;

      recognition.onstart = () => {
        setVoicePhase("ready");
        setSttStatus("Listening");
        setSttDetail("Mic on");
        start(true); // set running state but bypass countdown since it's voice
      };

      recognition.onresult = (event) => {
        let interimText = "";
        let finalText = "";
        for (let i = event.resultIndex; i < event.results.length; i++) {
          if (event.results[i].isFinal) {
            finalText += event.results[i][0].transcript + " ";
          } else {
            interimText += event.results[i][0].transcript;
          }
        }
        const cleanInterim = interimText.trim();
        const cleanFinal = finalText.trim();
        console.log("Speech Result:", { cleanInterim, cleanFinal });
        handleTranscript(cleanInterim, cleanFinal);
      };

      recognition.onerror = (event) => {
        console.error("Speech recognition error", event.error);
        if (event.error === 'not-allowed') {
          setSttStatus("Voice blocked");
          setSttDetail("Allow microphone access");
          setVoicePhase("error");
          stopVoice();
        } else if (event.error === 'network') {
          setSttStatus("Network error");
          setSttDetail("Retrying connection...");
        } else {
          setSttStatus("API Error");
          setSttDetail(`Error: ${event.error}`);
        }
      };

      const attemptRestart = () => {
        if (!voiceRef.current) return;
        try {
          recognition.start();
        } catch (e) {
          console.error("Failed to restart recognition, retrying in 1s...", e);
          setTimeout(attemptRestart, 1000);
        }
      };

      recognition.onend = () => {
        if (voiceRef.current) {
          // Add a small delay before restarting to avoid InvalidStateError, and loop if it fails
          setTimeout(attemptRestart, 250);
        }
      };

      recognitionRef.current = recognition;
      recognition.start();

      setVoiceOn(true);
      setSttProvider("Web Speech API");
    } catch (error) {
      setVoiceOn(false);
      setVoicePhase("error");
      setSttStatus("Voice blocked");
      setSttDetail(error.message || "Speech API failed");
    }
  }, [handleTranscript, start, stopVoice]);

  const toggleVoice = useCallback(() => {
    if (voiceOn) stopVoice();
    else startVoice();
  }, [startVoice, stopVoice, voiceOn]);

  useEffect(() => {
    recomputePxPerWord();
    updateReadingState();
  }, [blocks, recomputePxPerWord, updateReadingState]);

  useEffect(() => {
    window.addEventListener("resize", recomputePxPerWord);
    return () => {
      window.removeEventListener("resize", recomputePxPerWord);
      stopVoice();
    };
  }, [recomputePxPerWord, stopVoice]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (document.activeElement.tagName === "TEXTAREA" || document.activeElement.tagName === "INPUT") return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        const next = Math.min(blocks.length - 1, activeIndexRef.current + 1);
        setActiveIndex(next);
        activeIndexRef.current = next;
        
        const range = scriptIndex.ranges[next];
        if (range) cursorWordRef.current = range.start;
        
        // Scroll to the top of the selected block manually
        const node = paragraphRefs.current[next];
        const viewport = viewportRef.current;
        if (node && viewport) {
          const rect = node.getBoundingClientRect();
          const target = viewport.scrollTop + rect.top - (window.innerHeight * cue / 100) + 24;
          viewport.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
        }
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        const prev = Math.max(0, activeIndexRef.current - 1);
        setActiveIndex(prev);
        activeIndexRef.current = prev;
        
        const range = scriptIndex.ranges[prev];
        if (range) cursorWordRef.current = range.start;
        
        // Scroll to the top of the selected block manually
        const node = paragraphRefs.current[prev];
        const viewport = viewportRef.current;
        if (node && viewport) {
          const rect = node.getBoundingClientRect();
          const target = viewport.scrollTop + rect.top - (window.innerHeight * cue / 100) + 24;
          viewport.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
        }
      } else if (e.key === " " && !voiceOn) {
        e.preventDefault();
        toggleRun();
      }
    };
    window.addEventListener("keydown", handleKeyDown);
  }, [blocks.length, toggleRun, voiceOn, cue]);

  function renderLine(line, keyPrefix) {
    const isHeading = line.trim().startsWith("#");
    return splitInlineSegments(line).map((segment, index) => {
      const key = `${keyPrefix}-${index}`;
      if (segment.type === "strong" || isHeading) return <strong key={key}>{segment.text}</strong>;
      if (segment.type === "cue") return <span key={key} className="cue">{segment.text}</span>;
      return <span key={key}>{segment.text}</span>;
    });
  }

  return (
    <>
      <header className="topbar" aria-label="Prompter status">
        <div className="brand">
          <span className="brandMark" aria-hidden="true" />
          <div>
            <div className="brandTitle">CreatorPadi</div>
            <div className="brandSub">{totalWords} words • Built By Snowtech</div>
          </div>
        </div>

        <div className="modeSwitch" role="group" aria-label="Prompting mode">
          <button className={`modeButton ${!voiceOn ? "active" : ""}`} data-action="manual" type="button" onClick={stopVoice}>
            Manual
          </button>
          <button className={`modeButton ${voiceOn ? "active" : ""}`} data-action="follow-voice" type="button" onClick={startVoice}>
            Follow Voice
          </button>
        </div>

        <div className="statusGrid" aria-live="polite">
          <div className="metric" data-stat="wpm"><span>WPM</span><strong>{displayWpm}</strong></div>
          <div className="metric" data-stat="eta"><span>ETA</span><strong>{formatDuration(eta)}</strong></div>
          <div className="metric" data-stat="progress"><span>Done</span><strong>{Math.round(progress * 100)}%</strong></div>
        </div>
      </header>

      <main className="stage" aria-label="Teleprompter">
        <div className="progressRail" aria-hidden="true"><span style={{ width: `${Math.round(progress * 100)}%` }} /></div>
        <div className="cueLine" aria-hidden="true" />
        <div className="shade top" aria-hidden="true" />
        <div className="shade bottom" aria-hidden="true" />

        <section className="viewport" ref={viewportRef} onScroll={updateReadingState} tabIndex={0}>
          <div className="paper">
            <article className="content">
              {blocks.map((block, index) => (
                <p
                  key={`${block}-${index}`}
                  ref={(node) => { paragraphRefs.current[index] = node; }}
                  className={[
                    index === activeIndex ? "active" : "",
                    index < activeIndex ? "past" : "",
                    index > activeIndex ? "next" : ""
                  ].join(" ")}
                >
                  {block.split("\n").map((line, lineIndex) => (
                    <span key={`${index}-${lineIndex}`} className="linePart">
                      {renderLine(line, `${index}-${lineIndex}`)}
                      {lineIndex < block.split("\n").length - 1 ? <br /> : null}
                    </span>
                  ))}
                </p>
              ))}
            </article>
          </div>
        </section>
      </main>

      <aside className="outline" aria-label="Script outline">
        {blocks.map((block, index) => {
          const heading = block.split("\n").find((line) => line.trim().startsWith("#"));
          if (!heading) return null;
          return (
            <button
              key={`${heading}-${index}`}
              className={index === activeIndex ? "active" : ""}
              type="button"
              onClick={() => {
                const range = scriptIndex.ranges[index];
                if (range) cursorWordRef.current = range.start;
                const node = paragraphRefs.current[index];
                if (!node || !viewportRef.current) return;
                const target = viewportRef.current.scrollTop + node.getBoundingClientRect().top - (window.innerHeight * cue / 100) + 24;
                viewportRef.current.scrollTo({ top: Math.max(0, target), behavior: "smooth" });
              }}
            >
              {heading.replace(/^#+\s*/, "")}
            </button>
          );
        })}
      </aside>

      <nav className={`dock ${dockOpen ? "expanded" : "collapsed"}`} aria-label="Prompter controls">
        <div className="dockMain">
          <button className="tool primary" data-action="toggle-run" type="button" onClick={toggleRun}>{running ? "Pause" : "Start Reading"}</button>
          <button className="tool toggleDock" type="button" onClick={() => setDockOpen(!dockOpen)}>{dockOpen ? "Close Menu" : "Menu"}</button>
        </div>
        {dockOpen && (
          <div className="dockSecondary">
            <button className="tool" data-action="settings" type="button" onClick={() => { stop(); setTab("controls"); setPanelOpen(true); setDockOpen(false); }}>Settings</button>
            <button className="tool" data-action="top" type="button" onClick={() => { backToTop(); setDockOpen(false); }}>Back to Top</button>
            <button className="tool" data-action="slower" type="button" onClick={() => setWpm((value) => clamp(value - 8, MIN_WPM, MAX_WPM))}>Slower</button>
            <button className="tool" data-action="faster" type="button" onClick={() => setWpm((value) => clamp(value + 8, MIN_WPM, MAX_WPM))}>Faster</button>
            <button className="tool" data-action="bigger" type="button" onClick={() => setFont((value) => clamp(value + 2, 28, 96))}>Bigger Text</button>
            <button className="tool" data-action="smaller" type="button" onClick={() => setFont((value) => clamp(value - 2, 28, 96))}>Smaller Text</button>
            <button className={`tool ${mirror ? "active" : ""}`} data-action="mirror" type="button" onClick={() => { setMirror((value) => !value); setDockOpen(false); }}>Flip Text</button>
            <button className="tool" data-action="fullscreen" type="button" onClick={() => { document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen(); setDockOpen(false); }}>Full Screen</button>
            <button className="tool" data-action="script" type="button" onClick={() => { stop(); setDraftScript(script); setTab("script"); setPanelOpen(true); setDockOpen(false); }}>Script</button>
          </div>
        )}
      </nav>

      <section className={voiceHudClass} aria-live="polite">
        <div className="voiceState">
          <span className="statusDot" aria-hidden="true" />
          <div>
            <strong>{voiceOn ? sttStatus : "Manual mode"}</strong>
            <span>{voiceOn ? sttDetail : "Follow Voice is off"}</span>
          </div>
        </div>
        <p><b>{voiceOn ? sttProvider : "Manual"}</b>{heardText ? ` - ${heardText}` : voiceOn ? " - waiting for your words" : " - press Follow Voice for auto tracking"}</p>
      </section>

      {countdown ? <div className="countdown active">{countdown}</div> : null}

      {panelOpen ? (
        <section className="sheet" aria-modal="true" role="dialog" aria-labelledby="panelTitle">
          <div className="panel">
            <div className="panelHead">
              <div>
                <h1 id="panelTitle">Script Studio</h1>
                <p>{countWords(draftScript)} words</p>
              </div>
              <button className="ghostBtn" type="button" onClick={() => setPanelOpen(false)}>Close</button>
            </div>

            <div className="tabs" role="tablist" aria-label="Editor tabs">
              {["script", "controls"].map((name) => (
                <button key={name} className={`tab ${tab === name ? "active" : ""}`} type="button" onClick={() => setTab(name)}>
                  {name[0].toUpperCase() + name.slice(1)}
                </button>
              ))}
            </div>

            {tab === "script" ? (
              <div className="tabPane active">
                <textarea value={draftScript} onChange={(event) => setDraftScript(event.target.value)} spellCheck />
                <div className="panelActions">
                  <button className="ghostBtn danger" type="button" onClick={() => setDraftScript(defaultText)}>Reset</button>
                  <button className="solidBtn" type="button" onClick={() => {
                    setScript(draftScript);
                    activeIndexRef.current = 0;
                    setPanelOpen(false);
                    backToTop();
                  }}>Save Script</button>
                </div>
              </div>
            ) : null}

            {tab === "controls" ? (
              <div className="tabPane active">
                <div className="controlGrid">
                  <label className="control"><span className="controlTop"><span>Base speed</span><strong>{wpm} WPM</strong></span><input value={wpm} onChange={(event) => setWpm(Number(event.target.value))} type="range" min="60" max="260" /></label>
                  <label className="control"><span className="controlTop"><span>Font size</span><strong>{font}px</strong></span><input value={font} onChange={(event) => setFont(Number(event.target.value))} type="range" min="28" max="96" /></label>
                  <label className="control"><span className="controlTop"><span>Line height</span><strong>{lineHeight.toFixed(2)}</strong></span><input value={Math.round(lineHeight * 100)} onChange={(event) => setLineHeight(Number(event.target.value) / 100)} type="range" min="105" max="165" /></label>
                  <label className="control"><span className="controlTop"><span>Cue position</span><strong>{cue}%</strong></span><input value={cue} onChange={(event) => setCue(Number(event.target.value))} type="range" min="35" max="62" /></label>
                  <label className="control"><span className="controlTop"><span>Countdown</span><strong>{countdownSeconds}s</strong></span><input value={countdownSeconds} onChange={(event) => setCountdownSeconds(Number(event.target.value))} type="range" min="0" max="10" /></label>
                </div>
                <div className="optionGrid">
                  <label className="check"><input checked={mirror} onChange={(event) => setMirror(event.target.checked)} type="checkbox" /> <span>Flip Text</span></label>
                  <label className="check"><input checked={focus} onChange={(event) => setFocus(event.target.checked)} type="checkbox" /> <span>Focus line</span></label>
                  <label className="check"><input checked={outline} onChange={(event) => setOutline(event.target.checked)} type="checkbox" /> <span>Outline</span></label>
                </div>
                <div className="themeRow">
                  {["studio", "clean", "warm"].map((name) => (
                    <button key={name} className={`swatch ${theme === name ? "active" : ""}`} data-theme={name} type="button" onClick={() => setTheme(name)}><span />{name[0].toUpperCase() + name.slice(1)}</button>
                  ))}
                </div>
              </div>
            ) : null}

          </div>
        </section>
      ) : null}
    </>
  );
}
