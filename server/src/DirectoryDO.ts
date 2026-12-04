// Singleton directory (idFromName("directory")): invite code -> world id, player id -> world ids.
import { DurableObject } from "cloudflare:workers";
import { makeInvite } from "./util";
import type { Env } from "./index";

export class DirectoryDO extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS invites (
        code TEXT PRIMARY KEY,
        world_id TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS player_worlds (
        player_id TEXT NOT NULL,
        world_id TEXT NOT NULL,
        PRIMARY KEY (player_id, world_id)
      );
    `);
  }

  /** Allocates a unique invite for a new world and records the owner's membership. */
  createWorld(worldId: string, ownerId: string): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      const code = makeInvite();
      const taken = this.sql.exec("SELECT 1 FROM invites WHERE code = ?", code).toArray().length > 0;
      if (taken) continue;
      this.sql.exec("INSERT INTO invites (code, world_id) VALUES (?, ?)", code, worldId);
      this.addPlayerWorld(ownerId, worldId);
      return code;
    }
    throw new Error("could not allocate invite code");
  }

  resolveInvite(code: string): string | null {
    const row = this.sql.exec<{ world_id: string }>("SELECT world_id FROM invites WHERE code = ?", code).toArray()[0];
    return row ? row.world_id : null;
  }

  addPlayerWorld(playerId: string, worldId: string): void {
    this.sql.exec("INSERT OR IGNORE INTO player_worlds (player_id, world_id) VALUES (?, ?)", playerId, worldId);
  }

  removePlayerWorld(playerId: string, worldId: string): void {
    this.sql.exec("DELETE FROM player_worlds WHERE player_id = ? AND world_id = ?", playerId, worldId);
  }

  /** Forget a deleted world: its invite code and everyone's membership entries. */
  deleteWorld(worldId: string, invite: string): void {
    this.sql.exec("DELETE FROM invites WHERE code = ? AND world_id = ?", invite, worldId);
    this.sql.exec("DELETE FROM player_worlds WHERE world_id = ?", worldId);
  }

  listWorlds(playerId: string): string[] {
    return this.sql
      .exec<{ world_id: string }>("SELECT world_id FROM player_worlds WHERE player_id = ? LIMIT 100", playerId)
      .toArray()
      .map((r) => r.world_id);
  }
}
