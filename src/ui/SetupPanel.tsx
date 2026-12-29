import { useState, type ClipboardEvent, type FormEvent } from "react";
import { TORTOISE_PALETTE } from "../render/scene";
import type { RaceController } from "./useRaceController";

export function SetupPanel({ controller }: { controller: RaceController }) {
  const [name, setName] = useState("");
  const {
    state,
    addParticipantsBatch,
    removeParticipant,
    renameParticipant,
    start,
    reset,
  } = controller;
  const running = state.phase === "running";

  const submit = (event: FormEvent) => {
    event.preventDefault();
    // Accepts one or many names; "Speedy, Slowpoke , Turbo" all count.
    addParticipantsBatch(name);
    setName("");
  };

  const handlePaste = (event: ClipboardEvent<HTMLInputElement>) => {
    const pasted = event.clipboardData.getData("text");
    // A single-line input would silently drop newlines, so multiline pastes
    // bypass the field entirely and go straight to the batch parser.
    if (!pasted.includes("\n") && !pasted.includes("\r")) return;
    event.preventDefault();
    addParticipantsBatch(pasted);
  };

  return (
    <div className="flex flex-col gap-4">
      <form onSubmit={submit} className="flex gap-2">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onPaste={handlePaste}
          placeholder="Enter participants"
          disabled={running}
          autocomplete="off"
          autocorrect="off"
          spellcheck="false"
          className="flex-1 rounded border border-zinc-600 bg-zinc-800 px-3 py-2 text-sm outline-none focus:border-emerald-400 disabled:opacity-50"
        />
        <button
          type="submit"
          disabled={running || name.trim().length === 0}
          className="rounded bg-emerald-500 px-3 py-2 text-sm font-semibold text-zinc-900 hover:bg-emerald-400 disabled:opacity-40"
        >
          Add
        </button>
      </form>

      <ul className="flex flex-col gap-2">
        {state.participants.map((participant, index) => (
          <li key={participant.id} className="flex items-center gap-2">
            <span
              className="h-4 w-4 shrink-0 rounded-sm"
              style={{
                backgroundColor: `#${(TORTOISE_PALETTE[index % TORTOISE_PALETTE.length] ?? TORTOISE_PALETTE[0] ?? 0xe74c3c)
                  .toString(16)
                  .padStart(6, "0")}`,
              }}
            />
            <input
              type="text"
              value={participant.name}
              onChange={(e) => renameParticipant(participant.id, e.target.value)}
              disabled={running}
              autocomplete="off"
              autocorrect="off"
              spellcheck="false"
              className="min-w-0 flex-1 rounded border border-zinc-700 bg-zinc-800/60 px-2 py-1 text-sm outline-none focus:border-emerald-400 disabled:opacity-60"
            />
            <button
              onClick={() => removeParticipant(participant.id)}
              disabled={running}
              title="Remove"
              className="rounded px-2 py-1 text-sm text-zinc-400 hover:bg-red-500/20 hover:text-red-300 disabled:opacity-30"
            >
              ✕
            </button>
          </li>
        ))}
        {state.participants.length === 0 && (
          <li className="text-sm text-zinc-500">No tortoises yet — add a few!</li>
        )}
      </ul>

      <div className="flex gap-2">
        {running ? (
          <button
            onClick={reset}
            className="flex-1 rounded bg-zinc-600 px-3 py-2 text-sm font-semibold hover:bg-zinc-500"
          >
            Reset
          </button>
        ) : (
          <button
            onClick={start}
            disabled={state.participants.length === 0}
            className="flex-1 rounded bg-emerald-500 px-3 py-2 text-sm font-semibold text-zinc-900 hover:bg-emerald-400 disabled:opacity-40"
          >
            {state.phase === "finished" ? "Race again" : "Start race"}
          </button>
        )}
        {state.phase !== "setup" && (
          <button
            onClick={reset}
            className="rounded border border-zinc-600 px-3 py-2 text-sm hover:bg-zinc-700"
          >
            Reset
          </button>
        )}
      </div>
    </div>
  );
}
