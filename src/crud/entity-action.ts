import type { Model } from 'sequelize-typescript';
import type { Type } from '@nestjs/common';
import type { Actor, AuthUser, ReqCtx } from '../auth/auth-user.js';
import type { LimitDef } from '../acl/limits.js';
import type { Attrs, CollectionContext, OpContext } from './op-context.js';
import type { SlotName } from '../request/request-work.js';

/** An extra input an action asks for, such as a reason. The UI renders it in the action dialog. */
/** A choice of a `select` input: the value posted as it is (a boolean stays a boolean) and the words shown. */
export interface ActionInputOption {
  value: string | number | boolean;
  label: string;
}

export interface ActionInput {
  id: string;
  label: string;
  kind?: 'text' | 'textarea' | 'date' | 'select';
  required?: boolean;
  /** `select`: the choices; a value given outside them is refused with the other input problems (400). */
  options?: readonly ActionInputOption[];
}

/**
 * A business operation on one row, other than plain edit: activate, deactivate, approve, close...
 * The service declares what the action is; its checks and side effects are the step files in
 * `ops/<name>/`, run in file order around `run`. Each action is its own permission
 * (`resource.name`), so roles can be given exactly the actions they need.
 */
export interface EntityAction<M extends Model = Model, U extends Actor = AuthUser> {
  /** Route, folder and permission action: `deactivate` is `ops/deactivate/` and `party.deactivate`. */
  name: string;
  label: string;
  /** Permission action when it differs from `name`. */
  permission?: string;
  /** Row state the action starts from, e.g. `{ status: ['active'] }`. Also sent to the UI to enable buttons. */
  from?: Record<string, readonly string[]>;
  /** Confirmation text for the UI. */
  confirm?: string;
  danger?: boolean;
  inputs?: readonly ActionInput[];
  /**
   * `row` (default): one record, `POST /:id/actions/:name`. `bulk`: many records chosen by the user,
   * `POST /actions/:name` with `{ ids }`, all in one transaction, the steps run once per record and
   * every record's blockers are reported together. `collection`: no record (imports, recalculations),
   * `POST /actions/:name`, run with `runCollection`.
   */
  kind?: 'row' | 'bulk' | 'collection';
  /** What a grant of this action can be limited by (an amount, a quantity). Over the limit the action is blocked. */
  limits?: readonly LimitDef<M>[];
  /** Ids of the service's row guards this action does not run (a reopen action skips `period-lock`). */
  skipGuards?: readonly string[];
  /** Works on soft-deleted records (the generated `restore`). */
  onDeleted?: boolean;
  /** A reason this action cannot run on `row` right now (`null` when it can). Used for `_actions`; the steps still check. */
  available?(row: M, ctx: ReqCtx<U>): string | null;

  // ---- how the UI shows it ----
  icon?: string;
  iconColor?: string;
  tooltip?: string;
  /** A desk key, e.g. `Alt+A`. */
  shortcut?: string;
  /** `confirm` asks yes/no, `form` opens the action's inputs, `silent` runs at once. Defaults from `confirm` and `inputs`. */
  ui?: 'confirm' | 'form' | 'silent';
  /** Where the button goes: the toolbar or the row menu. */
  display?: 'toolbar' | 'menu';
  /** Menu section label. */
  group?: string;
  /** Keep the permission out of the role matrix (it is still enforced). */
  hideInAcl?: boolean;
  /** Class-validator DTO the input is validated against before any step runs; steps get an instance as `c.dto`. */
  input?: Type<object>;
  /** The action's main effect, between the `before` and `after` steps. Optional: steps may do all the work. */
  run?(c: OpContext<M, Attrs, unknown, U>): Promise<void>;
  /**
   * A `bulk` action that applies one of the entity's `row` actions to each chosen record: the name of that action for
   * the validated input (`{ status: 'inactive' }` → `deactivate`). Each record then goes exactly as
   * `POST /:id/actions/<that action>` would (its start state, limits, guards, `ops/<that action>/` steps and `run`),
   * all records checked first, and is audited under that action's name with `bulk` and `via` (this action). The bulk
   * action's own permission is what the caller needs. Leave `run` and `ops/<name>/` out.
   */
  each?(input: object): string;
  /** Main effect of a `collection` action. */
  runCollection?(c: CollectionContext<Attrs, unknown, U>): Promise<void>;
  /** What `run` does, in a few words, for the flow document: "status -> inactive". */
  effect?: string;
  /**
   * The action only reads (a report, print or label data): the row is read without a lock, and no after-write work
   * or audit row follows (nothing changed). Its answer is `c.result`.
   */
  readOnly?: boolean;
  /**
   * How long the action may run (`request/request-work.ts`): `fast` (default), `medium` for a report, `slow` for an
   * export, a closing, a recalculation or an import. Over it the request stops (a write is rolled back) with 503.
   */
  slot?: SlotName;
}

/** What the API tells the UI about an action. */
export interface ActionInfo {
  name: string;
  label: string;
  from: Record<string, readonly string[]> | null;
  confirm: string | null;
  kind: 'row' | 'bulk' | 'collection';
  danger: boolean;
  inputs: readonly ActionInput[];
  limits: ReadonlyArray<{ key: string; label: string; type: string }>;
  icon: string | null;
  iconColor: string | null;
  tooltip: string | null;
  shortcut: string | null;
  ui: 'confirm' | 'form' | 'silent';
  display: 'toolbar' | 'menu';
  group: string | null;
  hideInAcl: boolean;
}

/** What `?actions=1` adds to each record: whether the caller can run each action on it now, and why not. */
/**
 * Whether an action can run on a record now, and why not. `denied: 'permission'` when the user was not given the right
 * (shown apart from a record that cannot take the action, e.g. a system record); absent otherwise.
 */
export type ActionState = { allowed: boolean; reason: string | null; denied?: 'permission' };
