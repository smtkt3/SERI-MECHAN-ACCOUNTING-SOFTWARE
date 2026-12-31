import { useState } from 'react';
import { staffChatRequestSchema, type StaffChatRequest, type StaffContact } from '@erp/contracts';
import { Users, Megaphone } from 'lucide-react';
import type { StaffChannel } from './channel';

type Creation = Extract<StaffChatRequest, { action: 'room' }>;
export function GroupEditor({
  people,
  channel,
  announce,
  close,
}: {
  people: StaffContact[];
  channel: StaffChannel;
  announce: boolean;
  close: () => void;
}) {
  const [name, title] = useState('');
  const [selected, set] = useState<string[]>([]);
  const [announcement, broadcast] = useState(false);
  const [error, warn] = useState('');
  const [busy, waiting] = useState(false);
  const [attempt, save] = useState<Creation>();
  const scopes = new Map(
    people.map((p) => [p.branchId ?? '', p.branchName ?? 'Company-wide staff']),
  );
  const [scope, change] = useState(people[0]?.branchId ?? '');
  const eligible = Array.from(
    new Map(
      people.filter((p) => !p.branchId || p.branchId === scope).map((p) => [p.peer, p]),
    ).values(),
  );
  async function create() {
    const fields = {
      channel: 'staff' as const,
      action: 'room' as const,
      name: name.trim(),
      members: selected,
      branchId: scope || null,
      announcement,
    };
    const command = { ...fields, clientId: crypto.randomUUID() };
    if (
      attempt &&
      JSON.stringify({ ...attempt, clientId: command.clientId }) === JSON.stringify(command)
    )
      command.clientId = attempt.clientId;
    if (!staffChatRequestSchema.safeParse(command).success) {
      warn('Choose a name and up to 99 colleagues.');
      return;
    }
    save(command);
    waiting(true);
    warn('');
    try {
      await channel.exchange(command, AbortSignal.timeout(15000));
      close();
    } catch {
      warn('Unable to confirm. Check group permissions and members, then retry.');
    } finally {
      waiting(false);
    }
  }
  return (
    <form
      className="sc-form"
      onSubmit={(e) => {
        e.preventDefault();
        void create();
      }}
    >
      <h3>
        <Users size={17} /> New group
      </h3>
      <label>
        Group name
        <input
          required
          maxLength={64}
          value={name}
          placeholder="e.g. Ticketing team"
          onChange={(e) => {
            title(e.target.value);
          }}
        />
      </label>
      <label>
        Audience
        <select
          value={scope}
          onChange={(e) => {
            change(e.target.value);
            set([]);
          }}
        >
          {Array.from(scopes).map(([id, label]) => (
            <option key={id} value={id}>
              {label}
            </option>
          ))}
        </select>
      </label>
      {announce && (
        <label className="sc-tick">
          <input
            type="checkbox"
            checked={announcement}
            onChange={(e) => {
              broadcast(e.target.checked);
            }}
          />
          <Megaphone size={14} /> Only I can post announcements
        </label>
      )}
      <b>Members · {selected.length} selected</b>
      <small>Membership is fixed to protect earlier messages.</small>
      <div className="sc-options">
        {eligible.map((p) => (
          <label key={p.peer} className="sc-tick">
            <input
              type="checkbox"
              checked={selected.includes(p.peer)}
              onChange={(e) => {
                set(
                  e.target.checked ? [...selected, p.peer] : selected.filter((x) => x !== p.peer),
                );
              }}
            />
            {p.name}
          </label>
        ))}
      </div>
      {error && <small role="alert">{error}</small>}
      <div className="sc-tools">
        <button type="button" disabled={busy} onClick={close}>
          Cancel
        </button>
        <button
          type="submit"
          className="sc-primary"
          disabled={busy || !selected.length || !name.trim()}
        >
          Create group
        </button>
      </div>
    </form>
  );
}
