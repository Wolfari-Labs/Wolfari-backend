import { describe, expect, it } from 'vitest';
import { assertTypedDresscodeScopeAvailable } from './v11-scope-occupancy';
import type { TypedDecision, TypedProposal } from './v11-read-model';

const active = {
  id: 'decision',
  proposal_id: 'confirmed',
  scope_key: 'DAY:2026-12-10',
  active: true,
};
const confirmed = { id: 'confirmed', scope_key: active.scope_key, status: 'CONFIRMED' as const };
const scope = active.scope_key;

describe('typed Dresscode scope occupancy', () => {
  it.each(['DRAFT', 'VOTING', 'CLOSED'] as const)(
    'blocks a second creation while a %s proposal occupies the same scope',
    (status) => {
      expect(() =>
        assertTypedDresscodeScopeAvailable(
          { proposals: [{ id: 'pending', scope_key: scope, status }], decisions: [] },
          scope,
        ),
      ).toThrow(
        expect.objectContaining({
          code: 'STATE_CONFLICT',
          details: expect.objectContaining({
            reason: 'REPLACEMENT_PENDING',
            existing_proposal_id: 'pending',
            existing_status: status,
          }),
        }),
      );
    },
  );

  it('blocks new creation against an active confirmed decision without changing either record', () => {
    const state = { proposals: [confirmed], decisions: [active] };
    const before = structuredClone(state);
    expect(() => assertTypedDresscodeScopeAvailable(state, scope)).toThrow(
      expect.objectContaining({
        code: 'STATE_CONFLICT',
        details: expect.objectContaining({
          reason: 'DRESSCODE_SCOPE_OCCUPIED',
          existing_proposal_id: confirmed.id,
        }),
      }),
    );
    expect(state).toEqual(before);
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, scope, { baseDecisionId: 'stale' }),
    ).toThrow();
  });

  it('allows an explicit replacement of the current decision but still blocks a second pending replacement', () => {
    const state = { proposals: [confirmed], decisions: [active] };
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, scope, { baseDecisionId: active.id }),
    ).not.toThrow();
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        {
          ...state,
          proposals: [...state.proposals, { id: 'pending', scope_key: scope, status: 'DRAFT' }],
        },
        scope,
        { baseDecisionId: active.id },
      ),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: 'REPLACEMENT_PENDING' }),
      }),
    );
  });

  it('excludes only the draft being edited', () => {
    const own = { id: 'own', scope_key: scope, status: 'DRAFT' as const };
    const state = { proposals: [own], decisions: [] };
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, scope, { excludeProposalId: own.id }),
    ).not.toThrow();
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        { ...state, proposals: [...state.proposals, { ...own, id: 'other' }] },
        scope,
        { excludeProposalId: own.id },
      ),
    ).toThrow();
  });

  it('ignores cancelled proposals and inactive historical decisions', () => {
    const proposals: Pick<TypedProposal, 'id' | 'scope_key' | 'status'>[] = [
      confirmed,
      { id: 'cancelled', scope_key: scope, status: 'CANCELLED' },
    ];
    const decisions: Pick<TypedDecision, 'id' | 'proposal_id' | 'scope_key' | 'active'>[] = [
      { ...active, active: false },
    ];
    expect(() => assertTypedDresscodeScopeAvailable({ proposals, decisions }, scope)).not.toThrow();
  });

  it.each([
    [{ id: 'trip', scope_type: 'TRIP' }, 'TRIP'],
    [{ id: 'day', scope_type: 'DAY', plan_date: '2026-12-10' }, scope],
    [{ id: 'place', scope_type: 'ACTIVITY', activity_id: 'stop' }, 'ACTIVITY:stop'],
  ] as const)('reserves a standalone legacy dresscode scope (%j)', (legacy, candidate) => {
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        { proposals: [], decisions: [], legacy: [legacy] },
        candidate,
      ),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          reason: 'DRESSCODE_SCOPE_OCCUPIED',
          existing_dress_code_id: legacy.id,
        }),
      }),
    );
  });

  it('ignores historical legacy mirrors and reserves an active legacy decision without a mirror', () => {
    const state = {
      proposals: [],
      decisions: [],
      legacy: [{ id: 'history', scope_type: 'TRIP', reserves_scope: false }],
      legacy_decisions: [
        { id: 'old', proposal_id: 'old-proposal', scope_key: 'TRIP', active: false },
      ],
    };
    expect(() => assertTypedDresscodeScopeAvailable(state, 'TRIP')).not.toThrow();
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        { ...state, legacy_decisions: [{ ...state.legacy_decisions[0]!, active: true }] },
        'TRIP',
      ),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          reason: 'DRESSCODE_SCOPE_OCCUPIED',
          existing_proposal_id: 'old-proposal',
        }),
      }),
    );
  });

  it('does not let an explicit typed replacement bypass a reserving legacy record', () => {
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        {
          proposals: [confirmed],
          decisions: [active],
          legacy: [{ id: 'legacy', scope_type: 'DAY', plan_date: '2026-12-10' }],
        },
        scope,
        { baseDecisionId: active.id },
      ),
    ).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ existing_dress_code_id: 'legacy' }),
      }),
    );
  });

  it.each([
    ['DAY:2026-12-10', 'SESSION:2026-12-10:MORNING'],
    ['SESSION:2026-12-10:MORNING', 'DAY:2026-12-10'],
  ])('allows a confirmed %s and a new %s to coexist', (existingScope, candidate) => {
    const state = {
      proposals: [{ ...confirmed, scope_key: existingScope }],
      decisions: [{ ...active, scope_key: existingScope }],
    };
    expect(() => assertTypedDresscodeScopeAvailable(state, candidate)).not.toThrow();
    expect(() => assertTypedDresscodeScopeAvailable(state, existingScope)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: 'DRESSCODE_SCOPE_OCCUPIED' }),
      }),
    );
  });

  it('allows a session on a day reserved by a legacy whole-day dresscode', () => {
    const state = {
      proposals: [],
      decisions: [],
      legacy: [
        {
          id: 'legacy-day',
          scope_type: 'DAY',
          plan_date: '2026-12-10',
          reserves_scope: true,
        },
      ],
      legacy_decisions: [
        { id: 'legacy-decision', proposal_id: 'legacy-proposal', scope_key: scope, active: true },
      ],
    };
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, 'SESSION:2026-12-10:MORNING'),
    ).not.toThrow();
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, 'SESSION:2026-12-10:AFTERNOON'),
    ).not.toThrow();
    expect(() => assertTypedDresscodeScopeAvailable(state, scope)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          reason: 'DRESSCODE_SCOPE_OCCUPIED',
          existing_dress_code_id: 'legacy-day',
        }),
      }),
    );
  });

  it('allows a whole day or another session alongside an active legacy session', () => {
    const session = 'SESSION:2026-12-10:MORNING';
    const state = {
      proposals: [],
      decisions: [],
      legacy_decisions: [
        {
          id: 'legacy-session',
          proposal_id: 'legacy-proposal',
          scope_key: session,
          active: true,
        },
      ],
    };
    expect(() => assertTypedDresscodeScopeAvailable(state, scope)).not.toThrow();
    expect(() =>
      assertTypedDresscodeScopeAvailable(state, 'SESSION:2026-12-10:AFTERNOON'),
    ).not.toThrow();
    expect(() => assertTypedDresscodeScopeAvailable(state, session)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({ reason: 'DRESSCODE_SCOPE_OCCUPIED' }),
      }),
    );
  });

  it('blocks the identical pending session while allowing a whole-day scope on the same date', () => {
    const session = 'SESSION:2026-12-10:MORNING';
    const state = {
      proposals: [{ id: 'pending-session', scope_key: session, status: 'VOTING' as const }],
      decisions: [],
    };
    expect(() => assertTypedDresscodeScopeAvailable(state, scope)).not.toThrow();
    expect(() => assertTypedDresscodeScopeAvailable(state, session)).toThrow(
      expect.objectContaining({
        details: expect.objectContaining({
          reason: 'REPLACEMENT_PENDING',
          existing_proposal_id: 'pending-session',
        }),
      }),
    );
  });

  it.each([
    'TRIP',
    'DAY:2026-12-11',
    'SESSION:2026-12-10:MORNING',
    'SESSION:2026-12-10:AFTERNOON',
    'ACTIVITY:another-stop',
  ])('preserves independent and nested scopes (%s)', (candidate) => {
    expect(() =>
      assertTypedDresscodeScopeAvailable(
        { proposals: [confirmed], decisions: [active] },
        candidate,
      ),
    ).not.toThrow();
  });
});
