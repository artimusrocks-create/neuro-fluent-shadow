"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { AnimatePresence, animate, motion } from "motion/react";
import confetti from "canvas-confetti";
import {
  BookOpen,
  Bookmark,
  BookmarkCheck,
  Blocks,
  ChevronLeft,
  ChevronRight,
  Check,
  Menu,
  Mic,
  Play,
  Repeat,
  Search,
  Send,
  SkipBack,
  SkipForward,
  Square,
  Video,
  X,
} from "lucide-react";
import {
  ApiError,
  Cancelled,
  Sentence,
  WordInfo,
  alive,
  fetchClip,
  fetchScoreWords,
  fetchWords,
  findOffset,
  isStoreApp,
  newRun,
  openTelegram,
  playUrl,
  sendToTeacher,
  splitWords,
  stopAll,
  trackEvent,
  wait,
  wordAt,
} from "@/lib/client";
import { auditLink } from "@/lib/lessons";
import { scoreTake, ScoreResult } from "@/lib/score";
import { libId, review, setSettings, toggleSave, track, useProgress } from "@/lib/progress";
import { renderReel } from "@/lib/reels";
import { VOICES, pickVoice } from "@/lib/voices";
import { RU } from "@/lib/ru";
import { PACKS } from "@/lib/packs";
import Sheet from "./ui/Sheet";
import ReportButton from "./ui/ReportButton";
import Waveform from "./Waveform";
import { EmptyTake, Recording, primeMic, startRecording as openMic } from "@/lib/recorder";

// tts = speed asked from the voice; rate = extra browser slow-down (voice can't go below 0.7)
const SPEEDS = [
  { id: "0.5", tts: 0.7, rate: 0.715, label: "0.5×" },
  { id: "0.75", tts: 0.75, rate: 1, label: "0.75×" },
  { id: "1", tts: 1, rate: 1, label: "1.0×" },
  { id: "1.15", tts: 1.15, rate: 1, label: "1.15×" },
];
type Speed = (typeof SPEEDS)[number];
const ECHO_REPEATS = 3;
const BARS = 24;

const isLoud = (w: string) => /[A-Z]{2,}/.test(w.replace(/[^A-Za-z]/g, ""));
const stressFlags = (text: string, clear: string) => {
  const c = splitWords(clear);
  return splitWords(text).map((_, i) => isLoud(c[i] ?? ""));
};

function haptic(kind: "light" | "medium" | "success" = "light") {
  try {
    const hf = (window as unknown as { Telegram?: { WebApp?: { HapticFeedback?: { impactOccurred: (s: string) => void; notificationOccurred: (s: string) => void } } } })
      .Telegram?.WebApp?.HapticFeedback;
    if (hf) {
      if (kind === "success") hf.notificationOccurred("success");
      else hf.impactOccurred(kind);
      return;
    }
    navigator.vibrate?.(kind === "success" ? [20, 40, 20] : kind === "medium" ? 25 : 12);
  } catch {}
}

type Props = {
  text: string; // the phrase as it stands in the queue: shown and voiced before its breakdown arrives
  item: Sentence | null;
  loading: boolean;
  loadError: string;
  label: string;
  index: number;
  total: number;
  fromLibrary?: boolean;
  canSend?: boolean;
  onPrev: () => void;
  onNext: () => void;
  onClose: () => void;
  onFinish?: () => void; // the last phrase is done: show the finish screen
  onPrevTopic?: () => void; // pack topics: switch topic from the top bar (like a playlist)
  onNextTopic?: () => void;
  onRetry: () => void;
  onPasscodeNeeded: () => void;
};

export default function Practice(props: Props) {
  const { text, item: s, loading, loadError, label, index, total, fromLibrary, canSend, onPrev, onNext, onClose, onFinish, onPrevTopic, onNextTopic, onRetry, onPasscodeNeeded } = props;
  const progress = useProgress();
  const { gap, hide, cyrillic, tips, autoplay } = progress.settings;
  const voice = pickVoice(progress.settings.voice);
  const saved = !!s && progress.library.some((x) => x.id === libId(s.text));
  // Voice first: the phrase can be heard and repeated right away; stresses and linking fill in when the breakdown arrives.
  const phrase = s?.text ?? text.trim();
  // What it means: from the breakdown, or the pack's own translation (shown right away for pack phrases).
  const meaning = s?.ru || RU[phrase] || RU[text.trim()] || "";
  // A pack's own line under the phrase, e.g. which film it's from.
  const note = useMemo(() => PACKS.find((p) => p.notes?.[phrase])?.notes?.[phrase] ?? "", [phrase]);
  // The rulebook's letter codes, «Флэп (E)», mean nothing to a learner: show just the name.
  const ruleName = (r: string) => r.replace(/\s*\([A-ZА-Я]\)/g, "").trim();

  const words = useMemo(() => splitWords(phrase), [phrase]);
  const stressed = useMemo(() => (s ? stressFlags(s.text, s.clear) : []), [s]);
  const chunks = useMemo(() => (s ? (s.chunks?.length ? s.chunks : [s.text]) : []), [s]);

  const [speed, setSpeed] = useState<Speed>(SPEEDS[2]);
  const [active, setActive] = useState(-1);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const [turn, setTurn] = useState(0);
  const [error, setError] = useState("");
  const [revealed, setRevealed] = useState(false);

  const [recording, setRecording] = useState(false);
  const [recSecs, setRecSecs] = useState(0);
  const [bars, setBars] = useState<number[]>(() => new Array(BARS).fill(6));
  const recRef = useRef<Recording | null>(null);
  const rafRef = useRef(0);
  const opening = useRef(false);
  const [myTake, setMyTake] = useState<{ url: string; blob: Blob } | null>(null);
  // The offer of a personal voice breakdown: for everyone except Artem's own students and the Google Play app.
  const [store, setStore] = useState(true);
  useEffect(() => setStore(isStoreApp()), []);

  const [showResult, setShowResult] = useState(false);
  const [scoring, setScoring] = useState(false);
  const [score, setScore] = useState<ScoreResult | null>(null);
  const [shown, setShown] = useState(0);
  const [more, setMore] = useState(false);
  const [modelUrl, setModelUrl] = useState<string | null>(null);
  const [sendState, setSendState] = useState<"idle" | "sending" | "sent">("idle");
  const [reviewed, setReviewed] = useState<null | boolean>(null);

  const [sheet, setSheet] = useState<null | "details" | "words">(null);
  const [menu, setMenu] = useState(false);
  const [wordData, setWordData] = useState<WordInfo[] | null>(null);
  const [wordsLoading, setWordsLoading] = useState(false);
  const [reel, setReel] = useState<{ p: number; done?: boolean } | null>(null);

  useEffect(
    () => () => {
      stopAll();
      cancelAnimationFrame(rafRef.current);
      recRef.current?.cancel();
    },
    []
  );
  // A new phrase starts with the menu closed.
  useEffect(() => setMenu(false), [index, text]);
  // Start making the audio as soon as the phrase is on screen, so «Слушать» usually plays with no wait.
  // A failure here is ignored: pressing a button asks again and shows the error then.
  useEffect(() => {
    if (phrase) fetchClip(phrase, speed.tts, voice).catch(() => {});
  }, [phrase, speed.tts, voice]);
  const veiled = hide && !revealed;

  function handleError(e: unknown) {
    if (e instanceof Cancelled) return;
    if (e instanceof ApiError && e.kind === "passcode") {
      onPasscodeNeeded();
      setError("Нужен код доступа.");
      return;
    }
    setError(e instanceof Error ? e.message : "Что-то пошло не так. Попробуй ещё раз.");
  }

  function reset() {
    setBusy(null);
    setActive(-1);
    setRange(null);
    setStatus("");
    setTurn(0);
  }

  async function speak(token: number, text: string, offset: number, sp: Speed = speed) {
    setStatus("Загружаю голос…");
    const clip = await fetchClip(text, sp.tts, voice);
    if (!alive(token)) throw new Cancelled();
    const n = splitWords(text).length;
    setRange(offset >= 0 ? [offset, offset + n - 1] : null);
    setStatus("");
    const dur = await playUrl(
      token,
      clip.url,
      (t) => {
        if (offset < 0) return;
        const i = wordAt(clip.words, t);
        setActive(i < 0 ? -1 : offset + Math.min(i, n - 1));
      },
      sp.rate
    );
    setActive(offset >= 0 ? offset + n : -1);
    return dur;
  }

  async function yourTurn(token: number, seconds: number, text: string) {
    setStatus(text);
    await wait(token, Math.max(1200, seconds * gap * 1000 + 600), setTurn);
    setTurn(0);
    setStatus("");
  }

  // quiet: a failed automatic play (the browser blocked it, or the free limit) shows nothing; the ▶ button still works.
  async function run(mode: string, fn: (token: number) => Promise<void>, quiet = false) {
    if (busy === mode) {
      stopAll();
      reset();
      return;
    }
    const token = newRun();
    setError("");
    setBusy(mode);
    try {
      await fn(token);
    } catch (e) {
      if (!quiet) handleError(e);
    } finally {
      if (alive(token)) reset();
    }
  }

  const play = () =>
    phrase &&
    run("play", async (t) => {
      haptic();
      track("plays");
      await speak(t, phrase, 0);
    });

  // The phrase plays by itself once when it opens (setting «Звук сразу»).
  const autoKey = useRef("");
  useEffect(() => {
    if (!autoplay || !phrase || loadError) return;
    const k = `${index}|${text}`;
    if (autoKey.current === k) return;
    autoKey.current = k;
    const timer = setTimeout(() => run("play", async (t) => void (await speak(t, phrase, 0)), true), 250);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoplay, phrase, loadError, index, text]);

  const echo = () =>
    phrase &&
    run("echo", async (t) => {
      haptic();
      track("echoes");
      for (let r = 1; r <= ECHO_REPEATS; r++) {
        const dur = await speak(t, phrase, 0);
        await yourTurn(t, dur, `Твоя очередь · ${r}/${ECHO_REPEATS}`);
      }
    });

  const buildUp = () =>
    s &&
    run("build", async (t) => {
      track("builds");
      for (let i = chunks.length - 1; i >= 0; i--) {
        const piece = chunks.slice(i).join(" ");
        const offset = splitWords(chunks.slice(0, i).join(" ")).length;
        const dur = await speak(t, piece, offset);
        await yourTurn(t, dur, `Повтори · шаг ${chunks.length - i}/${chunks.length}`);
      }
    });

  const playPiece = (piece: string, key: string, sp: Speed = speed) =>
    s && run(key, async (t) => void (await speak(t, piece, findOffset(s.text, piece), sp)));

  // ---------- Recording with a live wave ----------
  // Works on iPhone too: see lib/recorder.ts (WAV first on Apple devices, MediaRecorder as a backup).
  async function startRecording() {
    if (recRef.current || opening.current) return;
    opening.current = true;
    primeMic(); // must run inside the tap itself, before any await (iOS)
    setError("");
    setMenu(false);
    stopAll();
    reset();
    try {
      const r = await openMic();
      recRef.current = r;
      const t0 = performance.now();
      const loop = () => {
        if (recRef.current !== r) return;
        const secs = (performance.now() - t0) / 1000;
        // One phrase never needs more than 30 seconds: stop by itself (keeps uploads small).
        if (secs > 30) {
          stopRecording();
          return;
        }
        setBars(r.levels(BARS).map((v) => 6 + Math.round(v * 104)));
        setRecSecs(Math.floor(secs));
        rafRef.current = requestAnimationFrame(loop);
      };
      setRecSecs(0);
      setBars(new Array(BARS).fill(6));
      setRecording(true);
      haptic("medium");
      rafRef.current = requestAnimationFrame(loop);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Нет доступа к микрофону. Разреши его в настройках браузера.");
    } finally {
      opening.current = false;
    }
  }

  async function stopRecording() {
    const r = recRef.current;
    if (!r) return;
    recRef.current = null;
    cancelAnimationFrame(rafRef.current);
    haptic("medium");
    setRecording(false);
    // Show «Слушаю…» right away: finishing the file can take a moment on iPhone.
    setShowResult(true);
    setScoring(true);
    setScore(null);
    try {
      const { blob } = await r.stop();
      const take = { url: URL.createObjectURL(blob), blob };
      setMyTake((old) => {
        if (old) URL.revokeObjectURL(old.url);
        return take;
      });
      track("records");
      rate(take);
    } catch (e) {
      setShowResult(false);
      setScoring(false);
      setError(e instanceof EmptyTake || e instanceof Error ? e.message : "Запись не получилась. Попробуй ещё раз.");
    }
  }

  async function rate(take: { url: string; blob: Blob }) {
    if (!s) return;
    setShowResult(true);
    setScoring(true);
    setScore(null);
    setShown(0);
    setMore(false);
    setSendState("idle");
    setReviewed(null);
    try {
      const [heard, model] = await Promise.all([fetchScoreWords(take.blob), fetchClip(s.text, 1, voice)]);
      setModelUrl(model.url);
      if (!heard.words.length) {
        setError("Ничего не слышно. Говори ближе к микрофону.");
        setShowResult(false);
        return;
      }
      const r = scoreTake({ target: s.text, stressed, model: model.words, user: heard.words, heard: heard.text });
      setScore(r);
      track("score", r.total);
      animate(0, r.total, { duration: 1.1, ease: "easeOut", onUpdate: (v) => setShown(Math.round(v)) });
      if (r.total >= 90) {
        haptic("success");
        setTimeout(() => confetti({ particleCount: 110, spread: 75, origin: { y: 0.35 }, colors: ["#fff1a8", "#c9bfff", "#d3f1e4", "#ffd6c4"] }), 500);
      }
    } catch (e) {
      setShowResult(false);
      handleError(e);
    } finally {
      setScoring(false);
    }
  }

  const compare = () =>
    myTake &&
    s &&
    run("compare", async (t) => {
      await speak(t, s.text, 0);
      await wait(t, 400);
      setActive(-1);
      setRange(null);
      await playUrl(t, myTake.url);
    });

  async function send() {
    if (!myTake || !s || sendState !== "idle") return;
    setSendState("sending");
    try {
      await sendToTeacher(myTake.blob, s.text, score?.total ?? null);
      setSendState("sent");
      haptic("success");
    } catch (e) {
      setSendState("idle");
      handleError(e);
    }
  }

  async function openWords() {
    setSheet("words");
    if (!s || wordData || wordsLoading) return;
    setWordsLoading(true);
    try {
      setWordData((await fetchWords(s.text)).words);
    } catch (e) {
      handleError(e);
      setSheet(null);
    } finally {
      setWordsLoading(false);
    }
  }

  async function makeReel() {
    if (!s || (reel && !reel.done)) return;
    setSheet(null);
    setReel({ p: 0 });
    try {
      const [slow, fast] = await Promise.all([fetchClip(s.text, 0.75, voice), fetchClip(s.text, 1.15, voice)]);
      const out = await renderReel({ s, stressed, slow, fast, onProgress: (p) => setReel({ p }) });
      const url = URL.createObjectURL(out.blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `neuro-fluent-shadow.${out.ext}`;
      a.click();
      track("reels");
      setReel({ p: 1, done: true });
      setTimeout(() => setReel(null), 3000);
    } catch (e) {
      setReel(null);
      handleError(e);
    }
  }

  // «dya WAN-na GRAB-ba DRINK»: each syllable, loud (CAPS) or quiet, as in the teacher's own transcription.
  const rhythmParts = useMemo(() => {
    if (!s?.rhythm) return [];
    return s.rhythm.split(/(\s+|-)/).map((t) => ({ t, loud: isLoud(t) }));
  }, [s]);

  const ringColor = !score ? "var(--lav-ink)" : score.total >= 75 ? "var(--mint-ink)" : score.total >= 55 ? "var(--lav-ink)" : "var(--peach-ink)";
  const isLast = index >= total - 1;

  const stopNow = () => {
    stopAll();
    reset();
  };
  const fromMenu = (fn: () => unknown) => () => {
    setMenu(false);
    fn();
  };

  return (
    <div className="practice" role="dialog" aria-label="Тренировка">
      <div className="practice-top">
        <button type="button" className={`icon-btn ${menu ? "hidden-btn" : ""}`} aria-label="Закрыть" onClick={onClose} tabIndex={menu ? -1 : 0}>
          <X size={20} />
        </button>
        <div className="top-title">
          <span className="top-topic">{label}</span>
          <span className="track-count">
            {index + 1} из {total}
          </span>
        </div>
        <button type="button" className={`icon-btn ${menu ? "on" : ""}`} aria-label={menu ? "Закрыть меню" : "Меню"} aria-expanded={menu} onClick={() => setMenu(!menu)}>
          {menu ? <X size={20} /> : <Menu size={20} />}
        </button>
      </div>

      <div className="stage">
        {phrase ? (
          <p className={`big-karaoke ${veiled ? "veiled" : ""}`} aria-hidden={veiled}>
            {words.map((w, i) => {
              const st = !range ? "" : i < range[0] || i > range[1] ? "dim" : i === active ? "now" : i < active ? "done" : "";
              return s ? (
                <motion.span
                  key={i}
                  className={`w ${stressed[i] ? "loud" : "soft"} ${st}`}
                  animate={{ scale: st === "now" ? 1.06 : 1, y: st === "now" ? -2 : 0 }}
                  transition={{ type: "spring", stiffness: 500, damping: 28 }}
                >
                  {w}
                </motion.span>
              ) : (
                <span key={i} className={`w plain ${st}`}>
                  {w}
                </span>
              );
            })}
          </p>
        ) : (
          !loadError && (
            <div className="skeleton" aria-label="Готовлю фразу">
              <i />
              <i />
              <i />
            </div>
          )
        )}
        {veiled ? (
          phrase && (
            <button type="button" className="chip-btn" style={{ alignSelf: "flex-start" }} onClick={() => setRevealed(true)}>
              Показать текст
            </button>
          )
        ) : (
          <>
            {phrase && meaning && <p className="ru-line">{meaning}</p>}
            {phrase && note && <p className="film-line">{note}</p>}
          </>
        )}
        {loadError && (
          <div style={{ display: "grid", gap: 12, justifyItems: "start" }}>
            <p className="error-line" style={{ textAlign: "left" }}>
              {loadError}
            </p>
            <button type="button" className="wide-btn light" onClick={onRetry}>
              Попробовать ещё раз
            </button>
          </div>
        )}
        {error && <p className="error-line">{error}</p>}
        {reel && <p className="loading-line">{reel.done ? "Видео сохранено" : `Делаю видео… ${Math.round(reel.p * 100)}%`}</p>}
      </div>

      <div className="dock">
        <div className="turn" aria-live="polite">
          {status ? <span>{status}</span> : !s && phrase && !loadError ? <span className="turn-wait">Готовлю разбор…</span> : null}
          {turn > 0 && (
            <span className="bar">
              <i style={{ width: `${turn * 100}%` }} />
            </span>
          )}
        </div>
        <div className="dock-row">
          <motion.button
            type="button"
            className={`play-btn ${busy ? "on" : ""}`}
            aria-label={busy ? "Стоп" : "Слушать"}
            onClick={busy ? stopNow : play}
            disabled={!phrase}
            whileTap={{ scale: 0.92 }}
          >
            {busy ? <Square size={20} fill="currentColor" /> : <Play size={24} fill="currentColor" />}
          </motion.button>
          <motion.button type="button" className="mic-big" aria-label="Записать себя" onClick={startRecording} disabled={!s} whileTap={{ scale: 0.92 }}>
            <Mic size={34} />
          </motion.button>
          {isLast && onFinish ? (
            <motion.button type="button" className="play-btn finish" aria-label="Готово, это последняя фраза" onClick={onFinish} whileTap={{ scale: 0.92 }}>
              <Check size={24} />
            </motion.button>
          ) : (
            <motion.button type="button" className="play-btn" aria-label="Следующая фраза" onClick={onNext} disabled={isLast} whileTap={{ scale: 0.92 }}>
              <SkipForward size={22} fill="currentColor" />
            </motion.button>
          )}
        </div>
      </div>

      {/* ☰ Everything else lives here */}
      <AnimatePresence>
        {menu && (
          <motion.div
            className="pmenu"
            role="dialog"
            aria-label="Меню"
            initial={{ opacity: 0, y: -10 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -10 }}
            transition={{ duration: 0.18 }}
          >
            <div className="pmenu-inner">
              <section className="pm-card">
                <p className="pm-h">Как это звучит в жизни</p>
                {!s ? (
                  <p className="pm-wait">
                    <span className="dots">
                      <i />
                      <i />
                      <i />
                    </span>
                    Разбираю ударения и склейки, это секунд 15
                  </p>
                ) : (
                  <>
                    {rhythmParts.length > 0 && (
                      <>
                        <p className="rhythm-big">
                          {rhythmParts.map((p, i) => (p.loud ? <b key={i}>{p.t}</b> : <span key={i}>{p.t}</span>))}
                        </p>
                        <span className="fast-label">ЗАГЛАВНЫЕ = ударение</span>
                      </>
                    )}
                    {s.blobs?.length > 0 && (
                      <>
                        <span className="fast-label">Что склеивается · нажми, чтобы послушать</span>
                        <div className="blob-pairs">
                          {s.blobs.map((b, i) => (
                            <button key={i} type="button" className="blob-pair" onClick={() => playPiece(b.written, `pair${i}`)}>
                              <span>{b.written}</span>
                              <span aria-hidden>→</span>
                              <b>{b.blob}</b>
                            </button>
                          ))}
                        </div>
                      </>
                    )}
                    {tips && s.shadow_tip && <p className="tip-bubble">{s.shadow_tip}</p>}
                  </>
                )}
              </section>

              <div className="pm-list">
                <button type="button" className="pm-row" onClick={fromMenu(echo)} disabled={!phrase}>
                  <Repeat size={20} /> Повторять за голосом ×3
                </button>
                <button type="button" className="pm-row" onClick={fromMenu(buildUp)} disabled={!s}>
                  <Blocks size={20} /> По кусочкам
                </button>
                <button type="button" className="pm-row" onClick={fromMenu(() => setSheet("details"))} disabled={!s}>
                  <Search size={20} /> Полный разбор
                </button>
                <button type="button" className="pm-row" onClick={fromMenu(openWords)} disabled={!s}>
                  <BookOpen size={20} /> Каждое слово
                </button>
                <button type="button" className={`pm-row ${saved ? "on" : ""}`} onClick={() => s && toggleSave(s)} disabled={!s}>
                  {saved ? <BookmarkCheck size={20} /> : <Bookmark size={20} />} {saved ? "Сохранено" : "Сохранить"}
                </button>
                <button type="button" className="pm-row" onClick={fromMenu(makeReel)} disabled={!s || (!!reel && !reel.done)}>
                  <Video size={20} /> Видео для Reels
                </button>
              </div>

              <p className="sheet-sec">Скорость</p>
              <div className="seg2" role="group" aria-label="Скорость">
                {SPEEDS.map((sp) => (
                  <button key={sp.id} type="button" className={speed.id === sp.id ? "on" : ""} onClick={() => setSpeed(sp)}>
                    {sp.label}
                  </button>
                ))}
              </div>

              <p className="sheet-sec">Голос</p>
              <div className="voices">
                {VOICES.map((v) => (
                  <button key={v.id} type="button" className={`voice ${voice === v.id ? "on" : ""}`} onClick={() => setSettings({ voice: v.id })} aria-pressed={voice === v.id}>
                    <b>{v.name}</b>
                    <span>{v.note}</span>
                  </button>
                ))}
              </div>

              <div className="pm-list">
                <button type="button" className="pm-row" onClick={fromMenu(onPrev)} disabled={index <= 0}>
                  <SkipBack size={20} /> Предыдущая фраза
                </button>
                {onPrevTopic && (
                  <button type="button" className="pm-row" onClick={fromMenu(onPrevTopic)}>
                    <ChevronLeft size={20} /> Предыдущая тема
                  </button>
                )}
                {onNextTopic && (
                  <button type="button" className="pm-row" onClick={fromMenu(onNextTopic)}>
                    <ChevronRight size={20} /> Следующая тема
                  </button>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Recording */}
      <AnimatePresence>
        {recording && s && (
          <motion.div className="rec-layer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
            <span className="rec-badge">
              <i /> Запись · 0:{String(recSecs).padStart(2, "0")}
            </span>
            <p className="rec-phrase">{s.text}</p>
            <div className="live-wave" aria-hidden>
              {bars.map((h, i) => (
                <i key={i} style={{ height: h }} />
              ))}
            </div>
            <div style={{ display: "grid", justifyItems: "center", gap: 12 }}>
              <motion.button type="button" className="stop-big" aria-label="Остановить запись" onClick={stopRecording} whileTap={{ scale: 0.92 }}>
                <Square size={28} fill="currentColor" />
              </motion.button>
              <span className="tip-line">Нажми, когда договоришь</span>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Result */}
      <AnimatePresence>
        {showResult && (
          <motion.div className="result-layer" initial={{ y: 40, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 40, opacity: 0 }} transition={{ type: "spring", stiffness: 260, damping: 26 }}>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button type="button" className="icon-btn" aria-label="Закрыть результат" onClick={() => setShowResult(false)}>
                <X size={20} />
              </button>
            </div>
            <div className="result-inner">
              <div className="ring">
                <svg width="200" height="200" viewBox="0 0 200 200" fill="none" aria-hidden>
                  <circle cx="100" cy="100" r="86" stroke="var(--line)" strokeWidth="16" />
                  <motion.circle
                    cx="100"
                    cy="100"
                    r="86"
                    stroke={ringColor}
                    strokeWidth="16"
                    strokeLinecap="round"
                    transform="rotate(-90 100 100)"
                    initial={{ pathLength: 0 }}
                    animate={{ pathLength: score ? score.total / 100 : 0.08 }}
                    transition={{ duration: score ? 1.1 : 0.4, ease: "easeOut" }}
                  />
                </svg>
                <div className="num">
                  {scoring ? (
                    <span>Слушаю…</span>
                  ) : (
                    <>
                      <b>{shown}</b>
                      <span>из 100</span>
                    </>
                  )}
                </div>
              </div>

              {score && (
                <>
                  <p className="result-verdict">{score.verdict}</p>
                  <div className="score-words" style={{ justifyContent: "center" }}>
                    {score.words.map((w, i) => (
                      <span key={i} className={`sw ${w.verdict === "ok" ? "v-ok" : w.verdict === "missed" ? "v-miss" : "v-warn"}`}>
                        {w.word}
                      </span>
                    ))}
                  </div>
                  <div className="stat-grid">
                    <div className="stat">
                      <b>{score.intelligibility}</b>
                      <span>Понятность</span>
                    </div>
                    <div className="stat">
                      <b>{score.rhythm}</b>
                      <span>Ритм</span>
                    </div>
                    <div className="stat">
                      <b>{score.pace}</b>
                      <span>Темп</span>
                    </div>
                  </div>
                  <button type="button" className="text-btn" onClick={() => setMore(!more)}>
                    {more ? "Скрыть подробности" : "Подробнее"}
                  </button>
                  {more && (
                    <>
                      <ul className="advice-list">
                        {score.advice.map((a, i) => (
                          <li key={i}>{a}</li>
                        ))}
                      </ul>
                      <p className="tip-line">Распознано: «{score.heard || "…"}»</p>
                      {modelUrl && myTake && (
                        <div style={{ width: "100%" }}>
                          <Waveform modelUrl={modelUrl} userUrl={myTake.url} />
                        </div>
                      )}
                    </>
                  )}
                  <div className="chip-row">
                    <button type="button" className={`chip-btn ${busy === "compare" ? "on" : ""}`} onClick={compare}>
                      <Play size={16} /> {busy === "compare" ? "Стоп" : "Модель, потом я"}
                    </button>
                    {canSend && (
                      <button type="button" className="chip-btn" onClick={send} disabled={sendState !== "idle"}>
                        <Send size={16} /> {sendState === "sent" ? "Отправлено" : sendState === "sending" ? "Отправляю…" : "Преподавателю"}
                      </button>
                    )}
                  </div>
                  {!canSend && !store && s && (
                    <div className="lesson-offer">
                      <p>
                        {score.total >= 75
                          ? "Звучит уже хорошо. Хочешь узнать, что мешает звучать совсем естественно? Пришли мне голосовое, отвечу голосовым с разбором."
                          : "Цифры показывают не всё. Пришли мне голосовое в Telegram, и я отвечу голосовым: что именно мешает и что с этим делать."}{" "}
                        Это бесплатно.
                      </p>
                      <button
                        type="button"
                        className="chip-btn"
                        onClick={() => {
                          trackEvent("lesson_audit");
                          openTelegram(auditLink(s.text, score.total));
                        }}
                      >
                        <Send size={16} /> Разбор от Артёма
                      </button>
                    </div>
                  )}
                  {fromLibrary && (
                    <div className="chip-row">
                      {reviewed === null ? (
                        <>
                          <button type="button" className="chip-btn" onClick={() => (review(s!.text, true), setReviewed(true))}>
                            Запомнил
                          </button>
                          <button type="button" className="chip-btn" onClick={() => (review(s!.text, false), setReviewed(false))}>
                            Повторить завтра
                          </button>
                        </>
                      ) : (
                        <span className="tip-line">{reviewed ? "Покажу её снова позже." : "Вернётся завтра."}</span>
                      )}
                    </div>
                  )}
                </>
              )}

              <div className="result-actions">
                <button type="button" className="wide-btn light" onClick={() => setShowResult(false)}>
                  Ещё раз
                </button>
                <button type="button" className="wide-btn" onClick={() => (setShowResult(false), isLast ? onClose() : onNext())}>
                  {isLast ? "Готово" : "Дальше →"}
                </button>
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Details sheet */}
      <Sheet open={sheet === "details"} onOpenChange={(v) => setSheet(v ? "details" : null)} title="Полный разбор">
        {s && (
          <>
            <div className="d-row">
              <span className="d-label">Куски</span>
              <div className="chunks">
                {chunks.map((c, i) => (
                  <button key={i} type="button" className="chunk" onClick={() => playPiece(c, `chunk${i}`)}>
                    ▶ {c}
                  </button>
                ))}
              </div>
            </div>
            <div className="d-row">
              <span className="d-label">Ударения</span>
              <div className="clear-text">
                {splitWords(s.clear).map((w, i) => (
                  <span key={i}>{isLoud(w) ? <b>{w}</b> : w} </span>
                ))}
              </div>
            </div>
            <div className="d-row">
              <span className="d-label">Ритм</span>
              <div className="beats">
                {splitWords(s.rhythm).map((w, wi) => (
                  <span key={wi} className="beat-word">
                    {w
                      .split("-")
                      .filter(Boolean)
                      .map((syl, si) => {
                        const L = syl.replace(/[^A-Za-z]/g, "");
                        const loud = L.length > 1 && L === L.toUpperCase();
                        return (
                          <span key={si} className={`beat ${loud ? "loud" : ""}`}>
                            <i className="dot" />
                            <span>{syl}</span>
                          </span>
                        );
                      })}
                  </span>
                ))}
              </div>
            </div>
            {s.blobs?.length > 0 && (
              <div className="d-row">
                <span className="d-label">Склейки</span>
                <ul className="blobs">
                  {s.blobs.map((b, i) => (
                    <li key={i}>
                      <button type="button" className="mini-play" onClick={() => playPiece(b.written, `blobrow${i}`, SPEEDS[1])} aria-label={`Послушать медленно: ${b.written}`}>
                        ▶
                      </button>
                      <span className="w">{b.written}</span>
                      <span className="arrow">→</span>
                      <span className="b">{b.blob}</span>
                      <span className="r">{ruleName(b.rule)}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {cyrillic && Object.keys(s.cyrillic ?? {}).length > 0 && (
              <div className="d-row">
                <span className="d-label">Кириллица</span>
                <div className="cyr">
                  {Object.entries(s.cyrillic ?? {}).map(([k, v]) => (
                    <span key={k}>
                      {k} → <b>{v}</b>
                    </span>
                  ))}
                </div>
              </div>
            )}
            {tips && s.ru_tip && <p className="tip-bubble">{s.ru_tip}</p>}
            {/* s.flags (the AI's own "how sure am I" notes) stay out of sight: learners read them as doubt. */}
            <ReportButton key={s.text} text={s.text} where="breakdown" />
          </>
        )}
      </Sheet>

      {/* Words sheet */}
      <Sheet open={sheet === "words"} onOpenChange={(v) => setSheet(v ? "words" : null)} title="Каждое слово">
        {wordsLoading && (
          <div className="skeleton">
            <i />
            <i />
            <i />
          </div>
        )}
        <div className="words">
          {wordData?.map((w, i) =>
            w.type === "function" ? (
              <div key={i} className="w-func">
                <span className="w-word">{w.word}</span>
                <span className="w-sound">{w.sound}</span>
                <span className="w-ru">{w.ru}</span>
                <span className="w-note">{w.note}</span>
              </div>
            ) : (
              <details key={i} className="w-content">
                <summary className="w-head">
                  <span className="w-word big">{w.word}</span>
                  <span className="w-sound">{w.sound}</span>
                  <span className="w-ru">{w.ru}</span>
                </summary>
                <div className="w-body">
                  <button type="button" className="mini-play" onClick={() => playPiece(w.word, `word${i}`, SPEEDS[2])} aria-label={`Послушать ${w.word}`}>
                    ▶
                  </button>
                  {w.nuance && (
                    <p>
                      <b>Нюанс:</b> {w.nuance}
                    </p>
                  )}
                  {w.etymology && (
                    <p>
                      <b>Этимология:</b> {w.etymology} {w.etymology_unsure && <span className="unsure">проверить</span>}
                    </p>
                  )}
                  {w.collocations && w.collocations.length > 0 && (
                    <ul className="collos">
                      {w.collocations.map((c, j) => (
                        <li key={j}>
                          <span className="en">{c.en}</span> <span className="ru">— {c.ru}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </details>
            )
          )}
        </div>
        {s && wordData && wordData.length > 0 && <ReportButton key={s.text} text={s.text} where="words" />}
      </Sheet>
    </div>
  );
}
