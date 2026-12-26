/**
 * Sessão que terminou fora desta tela (em outro aparelho ou em outra aba) enquanto o cronômetro
 * daqui seguia contando. O servidor recusa pausar/retomar/encerrar uma sessão assim; antes, a
 * tela só mostrava a recusa e continuava marcando tempo que não ia para lugar nenhum.
 *
 * Aqui se calcula o que dizer à pessoa: como a sessão terminou, quando, quanto ficou registrado
 * e quanto este aparelho contou depois do fim — tempo que ela pode lançar à mão, se estudou.
 */
export interface EndedLocalTimer {
  activity_id: string;
  intervals: { kind: "focus" | "pause"; started_at: string; ended_at: string | null }[];
}

export interface EndedServerSession {
  status: string;
  ended_at?: string | null;
  duration_seconds?: number | null;
  intervals?: { started_at: string; ended_at?: string | null }[] | null;
}

export interface EndedElsewhere {
  outcome: "finished" | "discarded";
  /** quando terminou no servidor; null se ele não informa */
  endedAt: string | null;
  /** tempo que ficou registrado (só sessão encerrada) */
  recordedSeconds: number;
  /** foco contado neste aparelho depois do fim: não está registrado em lugar nenhum */
  unrecordedSeconds: number;
  activityId: string;
}

/** A sessão segue aberta no servidor? Só o que ele comprovadamente fechou é tratado como fim. */
export function isOpenOnServer(server: EndedServerSession | null): boolean {
  return !!server && (server.status === "active" || server.status === "paused");
}

function serverEnd(server: EndedServerSession | null): number | null {
  if (!server) return null;
  const direct = server.ended_at ? Date.parse(server.ended_at) : NaN;
  if (Number.isFinite(direct)) return direct;
  // descartada não guarda o fim; o descarte fecha o intervalo aberto, então o último fim serve
  let last = NaN;
  for (const i of server.intervals ?? []) {
    const e = i.ended_at ? Date.parse(i.ended_at) : NaN;
    if (Number.isFinite(e) && !(e <= last)) last = e;
  }
  return Number.isFinite(last) ? last : null;
}

/**
 * `server` é a sessão como o servidor a tem agora (null = ele não a encontra mais).
 * Chame só depois de `isOpenOnServer` dizer que não está aberta.
 */
export function endedElsewhere(
  local: EndedLocalTimer,
  server: EndedServerSession | null,
  now: number,
): EndedElsewhere {
  const end = serverEnd(server);
  let unrecorded = 0;
  for (const i of local.intervals) {
    if (i.kind !== "focus") continue;
    let s = Date.parse(i.started_at);
    const e = i.ended_at ? Date.parse(i.ended_at) : now;
    if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
    // sem saber o fim, nada do que este aparelho contou tem registro garantido
    if (end !== null) s = Math.max(s, end);
    if (e > s) unrecorded += Math.floor((e - s) / 1000);
  }
  const finished = server?.status === "finished";
  return {
    outcome: finished ? "finished" : "discarded",
    endedAt: end !== null ? new Date(end).toISOString() : null,
    recordedSeconds: finished ? Math.max(0, server?.duration_seconds ?? 0) : 0,
    unrecordedSeconds: unrecorded,
    activityId: local.activity_id,
  };
}

/** Abaixo disto não vale oferecer o lançamento: é o atraso normal entre os aparelhos. */
export const MIN_UNRECORDED_SECONDS = 60;
/** Teto do lançamento manual no servidor (16 h). */
const MAX_MANUAL_MINUTES = 16 * 60;

/** Minutos a propor no lançamento manual (0 = não oferecer). */
export function minutesToOffer(unrecordedSeconds: number): number {
  if (unrecordedSeconds < MIN_UNRECORDED_SECONDS) return 0;
  return Math.min(MAX_MANUAL_MINUTES, Math.round(unrecordedSeconds / 60));
}
