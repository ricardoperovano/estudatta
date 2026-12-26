import { t as tx } from "@/i18n";
import * as React from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { useQueryClient } from "@tanstack/react-query";
import {
  Banner,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  Field,
  Input,
  Select,
  Spinner,
  Tag,
} from "@/components/ui";
import { useActiveSession, useActivities, useInvalidateAll, useToday, keys } from "@/api/queries";
import { useUser } from "@/api/session";
import { api, unwrap, errorMessage, isNetworkError, ApiError } from "@/api/client";
import { shouldAdopt } from "./adopt";
import { isGhostTimer } from "./ghost";
import { endedElsewhere, isOpenOnServer, minutesToOffer, type EndedElsewhere } from "./ended";
import { elapsedSeconds, useTimerStore } from "./store";
import type { LocalTimer } from "@/offline/db";
import { enqueueOp } from "@/offline/sync";
import { fmtClock, fmtDateTimeShort, fmtMinutes, fmtRemaining, fmtTime, isoDate } from "@/lib/format";
import { useOnline } from "@/lib/online";
import { uuid } from "@/lib/utils";
import { toast } from "@/components/ui/toast";
import type { StudySession } from "@/api/types";
import { TataCompanion } from "@/components/mascot/TataCompanion";
import { STUDY_TYPES, studyTypeLabel, type StudyType } from "@/api/study";
import { cn } from "@/lib/utils";
import { usePageTour } from "@/components/tour/use-tours";
import { sessaoFocoTour, sessaoInicioTour } from "@/tours/sessao";
import {
  StudyFields,
  studyFieldsPayload,
  validateStudyFields,
  type StudyFieldsValue,
} from "@/components/app/study-fields";
import {
  NoteSuggestions,
  ReadingPagesField,
  defaultStudyType,
  validatePagesRead,
} from "@/components/app/session-progress";
import type { Activity } from "@/api/types";

/** Aviso de que a sessão terminou fora desta tela, com a oferta de lançar o tempo que sobrou. */
function EndedElsewhereBanner({
  info,
  onRegister,
  onDismiss,
}: {
  info: EndedElsewhere;
  onRegister: (minutes: number) => void;
  onDismiss: () => void;
}) {
  const end = info.endedAt ? new Date(info.endedAt) : null;
  const when = !end
    ? ""
    : isoDate(end) === isoDate(new Date())
      ? tx("às {{v0}}", { v0: fmtTime(end) })
      : tx("em {{v0}}", { v0: fmtDateTimeShort(end) });
  const recorded = info.recordedSeconds < 60 ? tx("menos de 1 min") : fmtMinutes(info.recordedSeconds);
  const what =
    info.outcome === "finished"
      ? end
        ? tx("Esta sessão foi encerrada em outro aparelho ou em outra aba {{v0}} e registrou {{v1}}.", {
            v0: when,
            v1: recorded,
          })
        : tx("Esta sessão já tinha sido encerrada em outro aparelho ou em outra aba e registrou {{v0}}.", {
            v0: recorded,
          })
      : end
        ? tx("Esta sessão foi descartada em outro aparelho ou em outra aba {{v0}}, e nada dela ficou registrado.", {
            v0: when,
          })
        : tx("Esta sessão já tinha sido descartada em outro aparelho ou em outra aba, e nada dela ficou registrado.");
  const minutes = minutesToOffer(info.unrecordedSeconds);
  return (
    <Banner
      kind="conflict"
      actions={
        minutes > 0 ? (
          <>
            <Button size="sm" variant="secondary" onClick={() => onRegister(minutes)}>
              {tx("Registrar {{v0}}", { v0: fmtMinutes(minutes * 60) })}
            </Button>
            <Button size="sm" variant="ghost" onClick={onDismiss}>
              {tx("Não registrar")}
            </Button>
          </>
        ) : (
          <Button size="sm" variant="ghost" onClick={onDismiss}>
            {tx("Entendi")}
          </Button>
        )
      }
    >
      {what}
      {minutes > 0
        ? " " +
          tx(
            "Depois disso, este aparelho ainda contou {{v0}} de foco, que não foram registrados. Se você estudou nesse tempo, registre agora.",
            { v0: fmtMinutes(minutes * 60) },
          )
        : null}
    </Banner>
  );
}

/**
 * Cronômetro: número 72/96px tnum; controles Pausar / Encerrar; "Ajustar tempo ou trocar conteúdo".
 * setInterval só redesenha; a duração vem dos intervalos persistidos e o servidor é a fonte final.
 */
export default function TimerPage() {
  const user = useUser();
  const nav = useNavigate();
  const qc = useQueryClient();
  const [params] = useSearchParams();
  const invalidate = useInvalidateAll();
  const activities = useActivities();
  const today = useToday();
  const active = useActiveSession();
  const timer = useTimerStore((s) => s.timer);
  const hydrated = useTimerStore((s) => s.hydrated);
  const setTimer = useTimerStore((s) => s.set);
  const clearTimer = useTimerStore((s) => s.clear);
  const [now, setNow] = React.useState(() => Date.now());
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const [finishOpen, setFinishOpen] = React.useState(false);
  const [reviewOpen, setReviewOpen] = React.useState<StudySession | null>(null);
  const [adjustOpen, setAdjustOpen] = React.useState(false);
  const [conflict, setConflict] = React.useState<{
    session_id: string;
    activity_id: string;
    device_id: string | null;
  } | null>(null);
  const [starting, setStarting] = React.useState(false);
  // a sessão deste cronômetro terminou fora desta tela (outro aparelho, outra aba)
  const [ended, setEnded] = React.useState<EndedElsewhere | null>(null);
  const online = useOnline();
  const objetivoParam = params.get("objetivo");
  const tourReady = hydrated && !activities.isPending;
  usePageTour(sessaoInicioTour, tourReady && !timer && !objetivoParam);
  usePageTour(sessaoFocoTour, tourReady && !!timer);
  // vindo de revisões / próxima matéria: matéria, tópico e tipo de estudo pré-escolhidos
  const subjectParam = params.get("materia");
  const topicParam = params.get("topico");
  const tipoParam = params.get("tipo");
  const [activityId, setActivityId] = React.useState<string>(objetivoParam || "");
  const [studyType, setStudyType] = React.useState<StudyType>(
    () => STUDY_TYPES.find((t) => t.value === tipoParam)?.value ?? "teoria",
  );
  // enquanto a pessoa não escolher o tipo, ele segue a categoria do objetivo (leitura → leitura, prática → prática…)
  const typeTouched = React.useRef(!!STUDY_TYPES.find((t) => t.value === tipoParam));
  const chosenActivityId = activityId || activities.data?.find((a) => a.status === "active")?.id || "";
  const chosenCategory = activities.data?.find((a) => a.id === chosenActivityId)?.category;
  React.useEffect(() => {
    if (typeTouched.current || !chosenCategory) return;
    setStudyType(defaultStudyType(chosenCategory));
  }, [chosenCategory]);

  React.useEffect(() => {
    if (user) useTimerStore.getState().load(user.id);
  }, [user]);

  // visor: redesenha 1×/s enquanto ativo; pausado, a cada 15 s (o Tatá percebe pausa longa).
  // Recupera após bloqueio/recarga porque usa timestamps.
  React.useEffect(() => {
    if (!timer) return;
    const id = window.setInterval(() => setNow(Date.now()), timer.status === "active" ? 1000 : 15_000);
    const onVis = () => setNow(Date.now());
    document.addEventListener("visibilitychange", onVis);
    return () => {
      window.clearInterval(id);
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [timer]);

  // sessão ativa no servidor sem cronômetro local: no mesmo aparelho retoma sozinha;
  // em outro aparelho, oferece transferência explícita (nunca inicia outra em silêncio)
  const serverActive = active.data ?? null;
  const fromOtherDevice = !!serverActive && !!serverActive.device_id && serverActive.device_id !== deviceOf();
  // sessões encerradas/descartadas nesta visita: o cache de /sessions/active pode demorar a
  // atualizar (ou um refetch antigo pode chegar depois) e não podem ser readotadas
  const endedHere = React.useRef<Set<string>>(new Set());
  const forgetActive = React.useCallback(
    async (sessionId?: string | null) => {
      if (sessionId) endedHere.current.add(sessionId);
      await qc.cancelQueries({ queryKey: keys.activeSession });
      qc.setQueryData(keys.activeSession, null);
    },
    [qc],
  );
  const adopt = React.useCallback(async () => {
    if (!serverActive || !user) return;
    const act = activities.data?.find((a) => a.id === serverActive.activity_id);
    await setTimer({
      user_id: user.id,
      session_id: serverActive.id,
      client_uuid: serverActive.client_uuid || uuid(),
      activity_id: serverActive.activity_id,
      activity_title: act?.title || tx("Objetivo"),
      subject_id: serverActive.subject_id,
      topic_id: serverActive.topic_id,
      study_type: serverActive.study_type,
      kind: (serverActive.kind as "timer" | "pomodoro") || "timer",
      status: serverActive.status as "active" | "paused",
      started_at: serverActive.started_at || new Date().toISOString(),
      intervals: (serverActive.intervals || []).map((i) => ({
        kind: i.kind as "focus" | "pause",
        started_at: i.started_at,
        ended_at: i.ended_at ?? null,
      })),
      version: serverActive.version,
      synced: true,
    });
    setEnded(null); // assumiu outra sessão: o aviso da anterior já cumpriu o papel
  }, [serverActive, user, activities.data, setTimer]);
  React.useEffect(() => {
    const ok = shouldAdopt({
      hydrated,
      hasUser: !!user,
      hasLocalTimer: !!timer,
      serverActive,
      deviceId: deviceOf(),
      endedHere: endedHere.current,
    });
    if (ok) void adopt();
  }, [hydrated, user, timer, serverActive, adopt]);

  const cards = today.data?.data.cards ?? [];
  const defaultActivityId =
    activityId || activities.data?.find((a) => a.status === "active")?.id || cards[0]?.activity.id || "";
  const card = timer
    ? cards.find((c) => c.activity.id === timer.activity_id)
    : cards.find((c) => c.activity.id === defaultActivityId);
  const elapsed = elapsedSeconds(timer, now);
  const goalTarget = card?.summary ? card.summary.next_step_seconds + card.summary.logged : 0;
  const remainingToday = card?.summary ? Math.max(0, card.summary.next_step_seconds - elapsed) : 0;
  const progress = goalTarget > 0 ? Math.min(1, (card!.summary!.logged + elapsed) / goalTarget) : 0;

  const start = async () => {
    if (!user) return;
    const id = activityId || cards[0]?.activity.id || activities.data?.[0]?.id;
    if (!id) {
      setError(tx("Crie um objetivo antes de começar uma sessão."));
      return;
    }
    setError(null);
    setEnded(null); // começou outra sessão: o aviso da anterior já cumpriu o papel
    setStarting(true);
    const client_uuid = uuid();
    const startedAt = new Date().toISOString();
    const act = (activities.data || []).find((a) => a.id === id);
    const local: LocalTimer = {
      user_id: user.id,
      session_id: null,
      client_uuid,
      activity_id: id,
      activity_title: act?.title || card?.activity.title || tx("Objetivo"),
      subject_id: subjectParam,
      topic_id: topicParam,
      study_type: studyType,
      kind: "timer",
      status: "active",
      started_at: startedAt,
      intervals: [{ kind: "focus", started_at: startedAt, ended_at: null }],
      version: 1,
      synced: false,
    };
    try {
      const s = unwrap(
        await api.POST("/api/v1/sessions/start", {
          body: {
            activity_id: id,
            kind: "timer",
            client_uuid,
            started_at: startedAt,
            subject_id: subjectParam,
            topic_id: topicParam,
            study_type: studyType,
          },
        }),
      );
      local.session_id = s.id;
      local.version = s.version;
      local.synced = true;
      await setTimer(local);
      qc.invalidateQueries({ queryKey: keys.activeSession });
    } catch (e) {
      if (e instanceof ApiError && e.code === "session_active") {
        setConflict(e.details as { session_id: string; activity_id: string; device_id: string | null });
        qc.invalidateQueries({ queryKey: keys.activeSession });
      } else if (isNetworkError(e)) {
        await setTimer(local);
        await enqueueOp(
          user.id,
          "session.start",
          {
            activity_id: id,
            client_uuid,
            started_at: startedAt,
            kind: "timer",
            subject_id: subjectParam,
            topic_id: topicParam,
            study_type: studyType,
          },
          client_uuid,
        );
        toast.offline(
          tx("Sessão iniciada neste aparelho"),
          tx("Vamos sincronizar quando você voltar à internet."),
        );
      } else setError(errorMessage(e));
    } finally {
      setStarting(false);
    }
  };

  // vindo de "Começar sessão" na tela Hoje: inicia de imediato (uma vez) quando não há cronômetro
  const autoStarted = React.useRef(false);
  React.useEffect(() => {
    if (!hydrated || !user || timer || autoStarted.current || !objetivoParam || starting) return;
    if (active.isPending || activities.isPending) return;
    if (active.data) return;
    autoStarted.current = true;
    queueMicrotask(() => void start());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hydrated, user, timer, objetivoParam, active.isPending, active.data, activities.isPending]);

  // Sessão que terminou fora desta tela enquanto o cronômetro daqui seguia contando. Antes, o
  // servidor recusava pausar/retomar/encerrar e a tela só mostrava a recusa: a pessoa estudava
  // horas com um cronômetro que não registrava nada. Agora o cronômetro para, a tela explica o
  // que houve e oferece lançar o tempo contado depois do fim.
  // Só age com a palavra do servidor sobre *esta* sessão; sem resposta, nada muda.
  const reconciling = React.useRef(false);
  const reconcileEnded = async (local: LocalTimer, known?: StudySession): Promise<boolean> => {
    if (!user || !local.session_id || reconciling.current) return false;
    reconciling.current = true;
    try {
      let server: StudySession | null = known ?? null;
      if (!server) {
        try {
          server = unwrap(
            await api.GET("/api/v1/sessions/{session_id}", {
              params: { path: { session_id: local.session_id } },
            }),
          ) as StudySession;
        } catch (e) {
          // 404: o servidor não tem mais a sessão. Qualquer outra falha: sem resposta confiável.
          if (!(e instanceof ApiError) || e.status !== 404) return false;
        }
      }
      if (isOpenOnServer(server)) return false;
      const info = endedElsewhere(local, server, Date.now());
      autoStarted.current = true; // não iniciar outra sessão sozinho no lugar desta
      await forgetActive(local.session_id);
      await clearTimer(user.id);
      setFinishOpen(false);
      setAdjustOpen(false);
      setError(null);
      setEnded(info);
      invalidate();
      return true;
    } finally {
      reconciling.current = false;
    }
  };

  // o servidor já respondeu que a sessão aberta não é a deste cronômetro: confere e encerra aqui
  React.useEffect(() => {
    if (!timer || busy) return;
    const ghost = isGhostTimer({
      timer,
      serverActive: active.data ?? null,
      serverAnswered: active.isSuccess,
      answeredAt: active.dataUpdatedAt,
      online,
    });
    if (ghost) void reconcileEnded(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [timer, busy, active.data, active.isSuccess, active.dataUpdatedAt, online]);

  const transition = async (kind: "pause" | "resume") => {
    if (!timer || !user) return;
    setBusy(true);
    const at = new Date().toISOString();
    const intervals = timer.intervals.map((i) => (i.ended_at ? i : { ...i, ended_at: at }));
    intervals.push({ kind: kind === "pause" ? "pause" : "focus", started_at: at, ended_at: null });
    const next: LocalTimer = {
      ...timer,
      status: kind === "pause" ? "paused" : "active",
      intervals,
      version: timer.version + 1,
    };
    await setTimer(next);
    try {
      if (timer.session_id) {
        const s = unwrap(
          await api.POST(`/api/v1/sessions/{session_id}/${kind}` as "/api/v1/sessions/{session_id}/pause", {
            params: { path: { session_id: timer.session_id } },
            body: { at },
          }),
        );
        await setTimer({ ...next, version: s.version, synced: true });
      } else {
        await enqueueOp(user.id, `session.${kind}`, { client_uuid: timer.client_uuid, at });
      }
    } catch (e) {
      if (isNetworkError(e))
        await enqueueOp(user.id, `session.${kind}`, {
          session_id: timer.session_id,
          client_uuid: timer.client_uuid,
          at,
        });
      else if (e instanceof ApiError && e.status === 409 && (await reconcileEnded(timer))) {
        /* a sessão já tinha terminado fora daqui: o aviso na tela explica */
      } else {
        // o servidor não aplicou: o cronômetro volta ao que valia, em vez de seguir num estado
        // que só existe neste aparelho
        await setTimer(timer);
        setError(errorMessage(e));
      }
    } finally {
      setBusy(false);
    }
  };

  const finish = async (note?: string, study?: StudyFieldsValue, pagesRead?: number | null) => {
    if (!timer || !user) return;
    setBusy(true);
    const at = new Date().toISOString();
    const sp = study ? studyFieldsPayload(study) : null;
    const extra = {
      ...(sp
        ? {
            study_type: sp.study_type,
            questions_total: sp.questions_total,
            questions_correct: sp.questions_correct,
          }
        : {}),
      ...(pagesRead != null ? { pages_read: pagesRead } : {}),
    };
    try {
      if (timer.session_id) {
        const s = unwrap(
          await api.POST("/api/v1/sessions/{session_id}/finish", {
            params: { path: { session_id: timer.session_id } },
            body: { at, note: note || null, ...extra },
          }),
        );
        // já estava encerrada (em outro aparelho): o servidor devolve o que ficou registrado lá,
        // não o que este cronômetro marcou. Dizer "registrados" aqui esconderia a diferença.
        if (
          s.status === "finished" &&
          minutesToOffer(endedElsewhere(timer, s, Date.parse(at)).unrecordedSeconds) > 0 &&
          (await reconcileEnded(timer, s))
        )
          return;
        await forgetActive(s.id);
        await clearTimer(user.id);
        invalidate();
        if (s.needs_review) {
          setReviewOpen(s);
          return;
        }
        toast.success(
          tx("{{v0}} registrados", { v0: fmtMinutes(s.duration_seconds || 0) }),
          s.status === "discarded"
            ? tx("Sessão sem tempo válido foi descartada.")
            : tx("A pendência foi ajustada."),
        );
        nav("/app");
      } else {
        await enqueueOp(user.id, "session.finish", {
          client_uuid: timer.client_uuid,
          at,
          note: note || null,
          ...extra,
          intervals: timer.intervals.map((i) => ({ ...i, ended_at: i.ended_at ?? at })),
        });
        await forgetActive(timer.session_id);
        await clearTimer(user.id);
        toast.offline(
          tx("Sessão encerrada neste aparelho"),
          tx("Vamos sincronizar quando você voltar à internet."),
        );
        nav("/app");
      }
    } catch (e) {
      if (isNetworkError(e)) {
        await enqueueOp(user.id, "session.finish", {
          session_id: timer.session_id,
          client_uuid: timer.client_uuid,
          at,
          note: note || null,
          ...extra,
        });
        await clearTimer(user.id);
        toast.offline(
          tx("Sessão encerrada neste aparelho"),
          tx("Vamos sincronizar quando você voltar à internet."),
        );
        nav("/app");
      } else if (e instanceof ApiError && e.status === 409 && (await reconcileEnded(timer))) {
        /* a sessão já tinha sido descartada fora daqui: o aviso na tela explica */
      } else setError(errorMessage(e));
    } finally {
      setBusy(false);
      setFinishOpen(false);
    }
  };

  const discard = async () => {
    if (!timer || !user) return;
    setBusy(true);
    try {
      if (timer.session_id)
        await api.POST("/api/v1/sessions/{session_id}/discard", {
          params: { path: { session_id: timer.session_id } },
        });
      else await enqueueOp(user.id, "session.discard", { client_uuid: timer.client_uuid });
    } catch {
      /* se falhar offline, o servidor manterá a sessão para revisão */
    } finally {
      await forgetActive(timer.session_id);
      await clearTimer(user.id);
      invalidate();
      setBusy(false);
      nav("/app");
    }
  };

  const takeOver = async () => {
    if (!user) return;
    // transferência explícita: adota a sessão do outro aparelho neste
    setConflict(null);
    await qc.invalidateQueries({ queryKey: keys.activeSession });
    await adopt();
  };

  // Revisão da sessão longa. Fica fora dos ramos abaixo de propósito: encerrar limpa o cronômetro
  // deste aparelho, a tela passa para "Começar sessão" e, se o diálogo morasse só no ramo "em
  // sessão", ele nunca aparecia — a sessão ficava aguardando revisão para sempre, fora do saldo.
  const reviewDialog = reviewOpen ? (
    <ReviewDialog
      session={reviewOpen}
      onDone={() => {
        setReviewOpen(null);
        invalidate();
        nav("/app");
      }}
    />
  ) : null;

  if (!hydrated || activities.isPending) {
    return (
      <div className="flex justify-center py-20">
        <Spinner className="h-6 w-6" />
      </div>
    );
  }

  // --- estado: sem sessão → escolher objetivo e começar ---------------------
  if (!timer) {
    const list = activities.data?.filter((a) => a.status === "active") ?? [];
    const chosen = activityId || list[0]?.id || "";
    return (
      <div className="mx-auto flex max-w-[440px] flex-col gap-4">
        {reviewDialog}
        <h1 className="text-[25px]">{tx("Começar sessão")}</h1>
        {error ? <Banner kind="error">{error}</Banner> : null}
        {ended ? (
          <EndedElsewhereBanner
            info={ended}
            onRegister={(minutes) =>
              nav(
                `/app?registrar=1&objetivo=${ended.activityId}&minutos=${minutes}&data=${isoDate(
                  ended.endedAt ? new Date(ended.endedAt) : new Date(),
                )}`,
              )
            }
            onDismiss={() => setEnded(null)}
          />
        ) : null}
        {conflict || fromOtherDevice ? (
          <Banner
            kind="conflict"
            actions={
              <>
                <Button size="sm" variant="secondary" onClick={takeOver}>
                  {tx("Continuar neste aparelho")}
                </Button>
                <Button size="sm" variant="ghost" onClick={() => nav("/app")}>
                  {tx("Deixar como está")}
                </Button>
              </>
            }
          >
            {tx("Há uma sessão em andamento em outro aparelho. Você pode continuá-la aqui; nada é perdido.")}
          </Banner>
        ) : null}
        {list.length === 0 ? (
          <Banner kind="info">
            {tx("Nenhum objetivo ativo.")} <Link to="/app/objetivos/novo">{tx("Criar objetivo")}</Link>
          </Banner>
        ) : (
          <>
            <Field label={tx("Objetivo")} htmlFor="t-activity" data-tour="sessao-objetivo">
              <Select id="t-activity" value={chosen} onChange={(e) => setActivityId(e.target.value)}>
                {list.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.title}
                  </option>
                ))}
              </Select>
            </Field>
            {card?.summary ? (
              <p className="text-[14px] text-neutral-400">
                {cards.find((c) => c.activity.id === chosen)?.next_step}
              </p>
            ) : null}
            <fieldset className="flex flex-col gap-2" data-tour="sessao-tipo">
              <legend className="mb-2 text-[13px] text-neutral-300">{tx("Tipo de estudo")}</legend>
              <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={tx("Tipo de estudo")}>
                {STUDY_TYPES.map((t) => (
                  <button
                    key={t.value}
                    type="button"
                    role="radio"
                    aria-checked={studyType === t.value}
                    onClick={() => {
                      typeTouched.current = true;
                      setStudyType(t.value);
                    }}
                    className={cn(
                      "min-h-[36px] rounded-full border px-3 text-[13px] transition-colors duration-base",
                      studyType === t.value
                        ? "border-accent bg-accent-900 text-accent"
                        : "border-divider text-neutral-300 hover:text-primary",
                    )}
                  >
                    {t.label}
                  </button>
                ))}
              </div>
            </fieldset>
            <Button size="xl" block loading={starting} onClick={start} autoFocus data-tour="sessao-comecar">
              {tx("Começar sessão")}
            </Button>
            <Button variant="ghost" size="lg" onClick={() => nav("/app?registrar=1")}>
              {tx("Registrar manualmente")}
            </Button>
          </>
        )}
      </div>
    );
  }

  // --- estado: em sessão ------------------------------------------------------
  const label = [
    timer.activity_title,
    timer.label,
    timer.study_type ? studyTypeLabel(timer.study_type) : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const lastInterval = timer.intervals[timer.intervals.length - 1];
  const pausedFor =
    timer.status === "paused" && lastInterval?.kind === "pause"
      ? Math.max(0, Math.floor((now - Date.parse(lastInterval.started_at)) / 1000))
      : 0;
  const goalReached = !!card?.summary && card.summary.next_step_seconds > 0 && remainingToday === 0;
  return (
    <div className="glow-center -mx-gutter -mt-[max(56px,calc(24px+env(safe-area-inset-top,0px)))] flex min-h-dvh flex-col items-center gap-4 px-4 pb-6 pt-[max(56px,calc(24px+env(safe-area-inset-top,0px)))] text-center max-xs:-mx-3 desktop:-mx-12 desktop:-mt-10 desktop:min-h-dvh desktop:pt-10">
      <div className="flex w-full max-w-[560px] items-center justify-between">
        <Button variant="ghost-muted" size="md" onClick={() => nav("/app")}>
          {tx("Minimizar")}
        </Button>
        <Tag variant="neutral">{label}</Tag>
      </div>
      {error ? (
        <Banner kind="error" className="w-full max-w-[560px] text-left">
          {error}
        </Banner>
      ) : null}
      {!timer.synced ? (
        <Banner kind="offline" className="w-full max-w-[560px] text-left">
          {tx("Sessão salva neste aparelho. Vamos sincronizar quando você voltar à internet.")}
        </Banner>
      ) : null}
      <TataCompanion
        data-tour="sessao-tata"
        className="mt-auto"
        layout="column"
        chat
        size={104}
        scene={{ kind: "timer", status: timer.status, elapsed, pausedFor, goalReached }}
      />
      <div className="flex flex-col items-center gap-[10px]" data-tour="sessao-relogio">
        <span className="kicker text-neutral-400">
          {timer.status === "active" ? tx("Em sessão") : tx("Pausada")}
        </span>
        <span
          className="tnum text-[72px] font-semibold leading-none tracking-[-0.02em] desktop:text-[96px]"
          aria-live="off"
        >
          {fmtClock(elapsed)}
        </span>
        {card?.summary && card.summary.next_step_seconds > 0 ? (
          <span className="tnum text-[14px] text-neutral-300">
            {remainingToday > 0
              ? tx("Faltam {{v0}} para os {{v1}} de hoje", {
                  v0: fmtRemaining(remainingToday),
                  v1: fmtMinutes(card.summary.next_step_seconds),
                })
              : tx("Meta de hoje alcançada nesta sessão")}
          </span>
        ) : null}
        <div
          className="mt-1.5 h-1 w-[240px] overflow-hidden rounded-[2px] bg-neutral-800"
          role="progressbar"
          aria-valuenow={Math.round(progress * 100)}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-label={tx("Progresso da meta de hoje")}
        >
          <div
            className="h-full bg-accent transition-[width] duration-slow"
            style={{ width: `${progress * 100}%` }}
          />
        </div>
      </div>
      <div className="mt-auto flex w-full max-w-[560px] flex-col gap-3" data-tour="sessao-controles">
        <div className="flex gap-[10px]">
          {timer.status === "active" ? (
            <Button
              variant="secondary"
              size="xl"
              className="flex-1"
              onClick={() => transition("pause")}
              loading={busy}
            >
              {tx("Pausar")}
            </Button>
          ) : (
            <Button
              variant="secondary"
              size="xl"
              className="flex-1"
              onClick={() => transition("resume")}
              loading={busy}
            >
              {tx("Retomar")}
            </Button>
          )}
          <Button
            variant="primary"
            size="xl"
            className="flex-1"
            onClick={() => setFinishOpen(true)}
            disabled={busy}
          >
            {tx("Encerrar")}
          </Button>
        </div>
        <Button variant="ghost" size="sm" onClick={() => setAdjustOpen(true)}>
          {tx("Ajustar tempo ou trocar conteúdo")}
        </Button>
      </div>

      <Dialog open={finishOpen} onOpenChange={setFinishOpen}>
        <DialogContent
          mode="sheet"
          title={tx("Encerrar sessão")}
          description={tx("{{v0}} de foco serão registrados. Pausas não contam.", {
            v0: fmtMinutes(elapsed),
          })}
        >
          <FinishForm
            onConfirm={finish}
            onDiscard={discard}
            busy={busy}
            initialType={(timer.study_type as StudyFieldsValue["study_type"]) || "teoria"}
            activity={activities.data?.find((a) => a.id === timer.activity_id) ?? null}
          />
        </DialogContent>
      </Dialog>

      <Dialog open={adjustOpen} onOpenChange={setAdjustOpen}>
        <DialogContent
          mode="sheet"
          title={tx("Ajustar sessão")}
          description={tx("Você pode encerrar agora e corrigir a duração, ou descartar.")}
        >
          <div className="flex flex-col gap-2 text-left text-[14px] text-neutral-300">
            <p>
              {tx(
                "Trocar o conteúdo: ao encerrar, informe o que estudou na observação. A edição completa (matéria, tópico, páginas) fica no histórico de sessões.",
              )}
            </p>
          </div>
          <DialogActions>
            <Button variant="ghost" onClick={discard} disabled={busy}>
              {tx("Descartar sessão")}
            </Button>
            <Button
              variant="primary"
              onClick={() => {
                setAdjustOpen(false);
                setFinishOpen(true);
              }}
            >
              {tx("Encerrar e ajustar")}
            </Button>
          </DialogActions>
        </DialogContent>
      </Dialog>

      {reviewDialog}
    </div>
  );
}

function deviceOf() {
  try {
    return localStorage.getItem("estudatta.device_id");
  } catch {
    return null;
  }
}

/** Encerrar: tipo (+ questões), páginas lidas em leitura (o marcador do livro avança) e observação com sugestões. */
function FinishForm({
  onConfirm,
  onDiscard,
  busy,
  initialType,
  activity,
}: {
  onConfirm: (note?: string, study?: StudyFieldsValue, pagesRead?: number | null) => void;
  onDiscard: () => void;
  busy: boolean;
  initialType: StudyFieldsValue["study_type"];
  activity: Activity | null;
}) {
  const reading = activity?.category === "leitura";
  const [note, setNote] = React.useState("");
  const [pagesRead, setPagesRead] = React.useState<number | null>(null);
  const [study, setStudy] = React.useState<StudyFieldsValue>({
    study_type: initialType,
    questions_total: null,
    questions_correct: null,
  });
  const [error, setError] = React.useState<string | null>(null);
  const submit = () => {
    const err = validateStudyFields(study) ?? (reading ? validatePagesRead(pagesRead) : null);
    setError(err);
    if (!err) onConfirm(note, study, reading ? pagesRead : null);
  };
  return (
    <div className="flex flex-col gap-3 text-left">
      {reading && activity ? (
        <ReadingPagesField
          activityId={activity.id}
          material={activity.current_material}
          value={pagesRead}
          onChange={setPagesRead}
          idPrefix="t-read"
          autoFocus
        />
      ) : null}
      <StudyFields compact idPrefix="t-study" value={study} onChange={setStudy} />
      {error ? <Banner kind="error">{error}</Banner> : null}
      <Field label={tx("O que você estudou (opcional)")} htmlFor="f-note">
        <Input
          id="f-note"
          value={note}
          onChange={(e) => setNote(e.target.value)}
          placeholder={reading ? tx("Capítulo 3 · até a p. 58") : tx("Vocabulário · lista 12")}
          maxLength={2000}
        />
      </Field>
      <NoteSuggestions category={activity?.category} note={note} onPick={setNote} />
      <DialogActions>
        <Button variant="ghost" onClick={onDiscard} disabled={busy}>
          {tx("Descartar")}
        </Button>
        <Button variant="primary" size="lg" onClick={submit} loading={busy}>
          {tx("Registrar")}
        </Button>
      </DialogActions>
    </div>
  );
}

/** Sessão longa esquecida: pede revisão da duração antes de contar no saldo. Nada é apagado. */
function ReviewDialog({ session, onDone }: { session: StudySession; onDone: () => void }) {
  const [minutes, setMinutes] = React.useState(
    Math.min(240, Math.round((session.duration_seconds || 0) / 60)),
  );
  const [busy, setBusy] = React.useState(false);
  const [error, setError] = React.useState<string | null>(null);
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      unwrap(
        await api.PATCH("/api/v1/sessions/{session_id}", {
          params: { path: { session_id: session.id } },
          body: {
            duration_seconds: minutes * 60,
            resolve_review: true,
            clear_questions: false,
            reason: tx("revisão de sessão longa"),
          },
        }),
      );
      toast.success(tx("{{v0}} min registrados", { v0: minutes }));
      onDone();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open onOpenChange={(o) => !o && onDone()}>
      <DialogContent
        title={tx("Confirme a duração")}
        description={tx("O cronômetro ficou aberto por {{v0}}. Quanto desse tempo foi estudo de verdade?", {
          v0: fmtMinutes(session.duration_seconds || 0),
        })}
      >
        {error ? <Banner kind="error">{error}</Banner> : null}
        <Field
          label={tx("Minutos de estudo")}
          htmlFor="rv-min"
          hint={tx("A sessão só entra no saldo depois desta confirmação. Nada foi apagado.")}
        >
          <Input
            id="rv-min"
            type="number"
            min={1}
            max={960}
            value={minutes}
            onChange={(e) => setMinutes(Number(e.target.value) || 0)}
          />
        </Field>
        <DialogActions>
          <Button variant="ghost" onClick={onDone}>
            {tx("Revisar depois")}
          </Button>
          <Button variant="primary" onClick={confirm} loading={busy}>
            {tx("Confirmar {{v0}} min", { v0: minutes })}
          </Button>
        </DialogActions>
      </DialogContent>
    </Dialog>
  );
}
