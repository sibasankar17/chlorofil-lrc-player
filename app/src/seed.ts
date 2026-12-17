/**
 * The first-run workspace (`MountOptions.seed`): built through the same registry tools the shell
 * calls. The seed runs once, on an empty workspace; the library fills by its own sync.
 */
import { type CommandRegistry, type JsonObject, ROOT_ID, TRASH_TYPE } from "@chlorofil-os/core";
import {
  BROWSER,
  JOBS,
  LIBRARY,
  PLAYER,
  QUEUE,
  REVIEW,
  SENSORS,
  SERVER,
  SORTER,
  SOUND,
  STAGE,
} from "./types/names";

/** The root with the player, the stage, the sound card, the library, the saved views, the tool cards and the trash. */
export function seedWorkspace(registry: CommandRegistry): void {
  const call = (name: string, args: JsonObject) => {
    const result = registry.callToolSync(name, args, "ui");
    if (result.isError) {
      throw new Error(`Seed: ${name} failed: ${result.content[0]?.text ?? "no reason given"}`);
    }
  };
  call("workspace.card.rename", { cardId: ROOT_ID, title: "LRC Cards" });
  call("workspace.card.create", { parentId: ROOT_ID, type: PLAYER, title: "Now playing" });
  call("workspace.card.create", { parentId: ROOT_ID, type: STAGE, title: "Stage" });
  call("workspace.card.create", { parentId: ROOT_ID, type: SOUND, title: "Sound" });
  call("workspace.card.create", { parentId: ROOT_ID, type: QUEUE, title: "Queue" });
  call("workspace.card.create", { parentId: ROOT_ID, type: LIBRARY, title: "Library" });
  call("workspace.card.create", { parentId: ROOT_ID, type: REVIEW, title: "To review" });
  call("workspace.card.create", { parentId: ROOT_ID, type: SORTER, title: "Sorter" });
  call("workspace.card.create", { parentId: ROOT_ID, type: "container", title: "Playlists" });
  call("workspace.card.create", { parentId: ROOT_ID, type: JOBS, title: "Word sync" });
  call("workspace.card.create", { parentId: ROOT_ID, type: SERVER, title: "Navidrome" });
  call("workspace.card.create", { parentId: ROOT_ID, type: BROWSER, title: "Browser" });
  call("workspace.card.create", { parentId: ROOT_ID, type: SENSORS, title: "Sensors" });
  call("workspace.card.create", { parentId: ROOT_ID, type: TRASH_TYPE });
}
