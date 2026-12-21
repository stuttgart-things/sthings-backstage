/**
 * What "Resize a VM" will do, worked out in the browser before the request
 * is sent (#378): the VM's current size, the new one, and the window in
 * which the one-shot run restarts the VM and grows its filesystems.
 *
 * Mirrors stuttgart-things hack/claim-change.py (SIZES, window()), which
 * decides when the request is dispatched. Kept as plain functions so the
 * order service's change form (machinery-order-service ADR 0009) can use
 * them too.
 */

export interface Size {
  cpu: number;
  /** MiB, as spec.vm.memory (Proxmox) and spec.vm.ram (vSphere) hold it. */
  memory: number;
  /** GB. */
  disk: number;
}

/** xr-native-vm's sizes, as hack/claim-change.py SIZES. */
export const SIZES: Record<string, Size> = {
  small: { cpu: 2, memory: 4096, disk: 40 },
  medium: { cpu: 4, memory: 8192, disk: 64 },
  large: { cpu: 8, memory: 16384, disk: 100 },
  xlarge: { cpu: 16, memory: 24576, disk: 200 },
};

/**
 * Kinds whose one-shot run restarts the guest: Proxmox applies added CPU and
 * memory only on a restart from the host. The vSphere provider powers the VM
 * off and on itself when hot-add is off; its run only grows filesystems.
 */
export const RESTARTED_BY_RUN = new Set(['NativeProxmoxVM']);

export const TIME_ZONE = 'Europe/Berlin';
const EVENING = [19, 22] as const;
const HOUR = 60 * 60 * 1000;
export const RUN_WINDOW_MS = 24 * HOUR;

const num = (v?: string): number | undefined => {
  if (v === undefined || v.trim() === '') return undefined;
  const n = Number(v);
  return Number.isFinite(n) ? n : undefined;
};

/**
 * The VM's current size from machinery's infoFields (CPU, Memory, Disk;
 * stuttgart-things/flux cicd/machinery/watch-config.yaml). Undefined when
 * machinery does not serve them (before machinery#130).
 */
export const currentSize = (
  infoFields?: Record<string, string>,
): Partial<Size> | undefined => {
  if (!infoFields) return undefined;
  const size: Partial<Size> = {
    cpu: num(infoFields.CPU),
    memory: num(infoFields.Memory),
    disk: num(infoFields.Disk),
  };
  return size.cpu === undefined &&
    size.memory === undefined &&
    size.disk === undefined
    ? undefined
    : size;
};

/** The size name whose CPU and memory match, if any (the disk only grows). */
export const sizeName = (size?: Partial<Size>): string | undefined =>
  size
    ? Object.keys(SIZES).find(
        n => SIZES[n].cpu === size.cpu && SIZES[n].memory === size.memory,
      )
    : undefined;

const gib = (mib: number) => {
  const g = mib / 1024;
  return Number.isInteger(g) ? `${g} GiB` : `${g.toFixed(1)} GiB`;
};

/** "16 CPU / 24 GiB / 200 GB"; unknown parts are left out. */
export const formatSize = (size: Partial<Size>): string =>
  [
    size.cpu !== undefined ? `${size.cpu} CPU` : '',
    size.memory !== undefined ? gib(size.memory) : '',
    size.disk !== undefined ? `${size.disk} GB` : '',
  ]
    .filter(Boolean)
    .join(' / ');

/** The size the VM gets: the new size, but a disk never shrinks. */
export const targetSize = (
  name: string,
  current?: Partial<Size>,
): Size | undefined => {
  const next = SIZES[name];
  if (!next) return undefined;
  const disk =
    current?.disk !== undefined && current.disk > next.disk
      ? current.disk
      : next.disk;
  return { ...next, disk };
};

/** Wall-clock parts of an instant in Europe/Berlin. */
const berlinParts = (t: Date) => {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(t);
  const get = (type: string) => Number(parts.find(p => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    hour: get('hour'),
    minute: get('minute'),
    second: get('second'),
  };
};

/** Berlin's offset from UTC at an instant, in ms. */
const berlinOffset = (t: Date) => {
  const p = berlinParts(t);
  const asUtc = Date.UTC(
    p.year,
    p.month - 1,
    p.day,
    p.hour,
    p.minute,
    p.second,
  );
  return asUtc - Math.floor(t.getTime() / 1000) * 1000;
};

/** The instant of a Berlin wall-clock time (day may overflow, Date.UTC normalises it). */
export const berlinTime = (
  year: number,
  month: number,
  day: number,
  hour: number,
): Date => {
  const wall = Date.UTC(year, month - 1, day, hour);
  let t = wall - berlinOffset(new Date(wall));
  // Second pass for the days the offset changes (DST).
  t = wall - berlinOffset(new Date(t));
  return new Date(t);
};

export type RebootMode = 'evening' | 'now' | 'at' | 'none';

export interface Window {
  start: Date;
  end: Date;
}

/**
 * When the run may restart the VM and grow its filesystems, if the request
 * is sent at `now` -- hack/claim-change.py window(): `now` from the request
 * for 24 hours, `evening` the next 19:00-22:00 Berlin (tomorrow's from 22:00
 * on), `at` from the chosen time for 24 hours, `none` no run. The run only
 * happens if the pull request is merged before the window ends.
 */
export const resizeWindow = (
  mode: RebootMode | string | undefined,
  at: string | undefined,
  now: Date,
): Window | undefined => {
  if (mode === 'now') {
    return { start: now, end: new Date(now.getTime() + RUN_WINDOW_MS) };
  }
  if (mode === 'evening') {
    const p = berlinParts(now);
    const day = p.hour >= EVENING[1] ? p.day + 1 : p.day;
    return {
      start: berlinTime(p.year, p.month, day, EVENING[0]),
      end: berlinTime(p.year, p.month, day, EVENING[1]),
    };
  }
  if (mode === 'at' && at) {
    // Without an offset hack/claim-change.py reads the time as Berlin's.
    const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(:\d{2}(\.\d+)?)?$/.exec(
      at.trim(),
    );
    const start = m
      ? new Date(
          berlinTime(
            Number(m[1]),
            Number(m[2]),
            Number(m[3]),
            Number(m[4]),
          ).getTime() +
            Number(m[5]) * 60 * 1000,
        )
      : new Date(at);
    if (Number.isNaN(start.getTime())) return undefined;
    return { start, end: new Date(start.getTime() + RUN_WINDOW_MS) };
  }
  return undefined;
};

const formatMinutes = (m: number) =>
  m >= 60 ? `${Math.floor(m / 60)} h ${m % 60} min` : `${m} min`;

/** "Sun, 20 Dec 2026, 19:00" in Europe/Berlin. */
export const formatBerlin = (t: Date): string =>
  new Intl.DateTimeFormat('en-GB', {
    timeZone: TIME_ZONE,
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(t);

const sameBerlinDay = (a: Date, b: Date) => {
  const x = berlinParts(a);
  const y = berlinParts(b);
  return x.year === y.year && x.month === y.month && x.day === y.day;
};

/** "Sun, 20 Dec 2026, 19:00 – 22:00" or, across days, both full times. */
export const formatWindow = (w: Window): string => {
  if (sameBerlinDay(w.start, w.end)) {
    const end = new Intl.DateTimeFormat('en-GB', {
      timeZone: TIME_ZONE,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).format(w.end);
    return `${formatBerlin(w.start)} – ${end}`;
  }
  return `${formatBerlin(w.start)} – ${formatBerlin(w.end)}`;
};

export interface ResizeInput {
  kind?: string;
  name?: string;
  infoFields?: Record<string, string>;
  size?: string;
  reboot?: string;
  rebootAt?: string;
}

export interface ResizeSummary {
  /** "xlarge (16 CPU / 24 GiB / 200 GB) → medium (4 CPU / 8 GiB / 200 GB)" */
  change: string;
  /** Notes on the change itself (disk kept, unknown current size). */
  notes: string[];
  /** What happens inside the VM and when. */
  restart: string;
  /** The VM already has this size: the request opens no pull request. */
  unchanged: boolean;
  /** One line for the review page. */
  line: string;
}

/** Everything the warning says, or undefined until a VM and a size are picked. */
export const summarize = (
  input: ResizeInput,
  now: Date,
): ResizeSummary | undefined => {
  if (!input.name || !input.size || !SIZES[input.size]) return undefined;
  const current = currentSize(input.infoFields);
  const target = targetSize(input.size, current)!;
  const currentName = sizeName(current);
  const notes: string[] = [];

  const unchanged =
    current?.cpu === target.cpu &&
    current?.memory === target.memory &&
    (current?.disk === undefined || current.disk === target.disk);

  const from = current
    ? `${currentName ?? 'custom'} (${formatSize(current)})`
    : 'current size unknown';
  const change = `${input.name}: ${from} → ${input.size} (${formatSize(target)})`;
  if (!current) {
    notes.push(
      'machinery does not report the current size of this VM, so only the new size is shown.',
    );
  }
  if (current?.disk !== undefined && current.disk > SIZES[input.size].disk) {
    notes.push(`The disk stays at ${current.disk} GB: a disk never shrinks.`);
  }

  const restarted = RESTARTED_BY_RUN.has(input.kind ?? '');
  const w = resizeWindow(input.reboot, input.rebootAt, now);
  let restart: string;
  if (unchanged) {
    restart =
      'The VM already has this size: the request opens no pull request and nothing happens.';
  } else if (input.reboot === 'none' || !w) {
    restart = restarted
      ? 'No restart by the platform: added CPU and memory apply only after you restart the VM, and growing the filesystems is yours to do.'
      : 'No run in the VM: growing the filesystems into the bigger disk is yours to do.';
  } else {
    const what = restarted
      ? 'The VM is restarted and its filesystems grown'
      : 'The filesystems are grown';
    const left = Math.max(
      0,
      Math.floor((w.end.getTime() - now.getTime()) / 60000),
    );
    if (input.reboot === 'evening' && now >= w.start) {
      // Inside tonight's window (#378): it is already running, only the
      // minutes up to its end are left for the merge.
      restart = `${what} as soon as the pull request is merged -- tonight's window is already open and ends at ${formatBerlin(w.end)}, ${TIME_ZONE} time. Only ${formatMinutes(left)} are left for the merge; after that nothing runs in the VM. Choose "From a time I choose" for a later evening.`;
    } else {
      const when =
        input.reboot === 'now'
          ? `right after the merge (if merged by ${formatBerlin(w.end)})`
          : `on ${formatWindow(w)}`;
      restart = `${what} ${when}, ${TIME_ZONE} time. If the pull request is merged after ${formatBerlin(w.end)}, nothing runs in the VM.`;
    }
  }
  if (!unchanged && !restarted) {
    notes.push(
      'vSphere powers the VM off and on itself when CPU or memory hot-add is off.',
    );
  }

  // The review page shows this line as it was when the field last rendered
  // (#378): it does not move on by itself. So it names when it stops being
  // true -- the window is fixed when the request is sent.
  let run = '; no run';
  if (w && input.reboot !== 'none') {
    if (input.reboot === 'now') {
      run = '; run right after the merge, for 24 hours from sending';
    } else if (input.reboot === 'evening') {
      const next = resizeWindow('evening', undefined, w.end)!;
      run = `; run ${formatWindow(w)} if sent before ${formatBerlin(w.end)}, else ${formatWindow(next)}`;
    } else {
      run = `; run ${formatWindow(w)}`;
    }
  }
  const line = unchanged
    ? `${input.name} already is ${input.size}: no change`
    : `${change}${run}`;

  return { change, notes, restart, unchanged, line };
};
