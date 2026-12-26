import { describe, expect, it } from "vitest";
import { endedElsewhere, isOpenOnServer, minutesToOffer, type EndedLocalTimer } from "./ended";

const at = (hhmm: string) => `2026-12-19T${hhmm}:00.000Z`;
const ms = (hhmm: string) => Date.parse(at(hhmm));

/** O caso real: sessão descartada em outro aparelho às 21:26; este seguiu contando até 23:24. */
const local: EndedLocalTimer = {
  activity_id: "obj-1",
  intervals: [
    { kind: "focus", started_at: at("21:09"), ended_at: at("21:19") },
    { kind: "pause", started_at: at("21:19"), ended_at: at("21:25") },
    { kind: "focus", started_at: at("21:25"), ended_at: at("21:45") }, // atravessa o descarte
    { kind: "pause", started_at: at("21:45"), ended_at: at("22:08") },
    { kind: "focus", started_at: at("22:08"), ended_at: null }, // ainda "contando"
  ],
};

describe("isOpenOnServer", () => {
  it("só trata como fim o que o servidor comprovadamente fechou", () => {
    expect(isOpenOnServer({ status: "active" })).toBe(true);
    expect(isOpenOnServer({ status: "paused" })).toBe(true);
    expect(isOpenOnServer({ status: "finished" })).toBe(false);
    expect(isOpenOnServer({ status: "discarded" })).toBe(false);
    expect(isOpenOnServer(null)).toBe(false);
  });
});

describe("endedElsewhere", () => {
  it("descartada: nada registrado; conta só o foco depois do descarte", () => {
    const info = endedElsewhere(
      local,
      {
        status: "discarded",
        ended_at: null,
        intervals: [
          { started_at: at("21:09"), ended_at: at("21:19") },
          { started_at: at("21:19"), ended_at: at("21:25") },
          { started_at: at("21:25"), ended_at: at("21:26") }, // fechado pelo descarte
        ],
      },
      ms("23:24"),
    );
    expect(info.outcome).toBe("discarded");
    expect(info.endedAt).toBe(at("21:26"));
    expect(info.recordedSeconds).toBe(0);
    // 21:26–21:45 (19 min) + 22:08–23:24 (76 min); as pausas e o foco anterior ficam de fora
    expect(info.unrecordedSeconds).toBe((19 + 76) * 60);
    expect(info.activityId).toBe("obj-1");
  });

  it("encerrada: informa o que ficou registrado e o que veio depois", () => {
    const info = endedElsewhere(
      local,
      { status: "finished", ended_at: at("21:45"), duration_seconds: 30 * 60, intervals: [] },
      ms("22:38"),
    );
    expect(info.outcome).toBe("finished");
    expect(info.endedAt).toBe(at("21:45"));
    expect(info.recordedSeconds).toBe(30 * 60);
    expect(info.unrecordedSeconds).toBe(30 * 60); // 22:08–22:38
  });

  it("sem saber quando terminou, nada do que foi contado aqui tem registro", () => {
    const info = endedElsewhere(local, null, ms("22:38"));
    expect(info.outcome).toBe("discarded");
    expect(info.endedAt).toBeNull();
    expect(info.unrecordedSeconds).toBe((10 + 20 + 30) * 60);
  });

  it("o aparelho estava pausado desde antes do fim: não há tempo a oferecer", () => {
    const paused: EndedLocalTimer = {
      activity_id: "obj-1",
      intervals: [
        { kind: "focus", started_at: at("21:09"), ended_at: at("21:19") },
        { kind: "pause", started_at: at("21:19"), ended_at: null },
      ],
    };
    const info = endedElsewhere(paused, { status: "finished", ended_at: at("21:30"), duration_seconds: 600 }, ms("23:00"));
    expect(info.unrecordedSeconds).toBe(0);
    expect(minutesToOffer(info.unrecordedSeconds)).toBe(0);
  });
});

describe("minutesToOffer", () => {
  it("ignora o atraso normal entre aparelhos e respeita o teto do lançamento manual", () => {
    expect(minutesToOffer(0)).toBe(0);
    expect(minutesToOffer(59)).toBe(0);
    expect(minutesToOffer(60)).toBe(1);
    expect(minutesToOffer(95 * 60)).toBe(95);
    expect(minutesToOffer(40 * 3600)).toBe(16 * 60);
  });
});
