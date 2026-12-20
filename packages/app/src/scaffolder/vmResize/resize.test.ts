import {
  berlinTime,
  currentSize,
  formatBerlin,
  formatWindow,
  resizeWindow,
  sizeName,
  summarize,
  targetSize,
} from './resize';

const iso = (d?: Date) => d?.toISOString();

describe('berlinTime', () => {
  it('knows winter (CET) and summer (CEST) time', () => {
    expect(iso(berlinTime(2026, 12, 20, 19))).toBe('2026-12-20T18:00:00.000Z');
    expect(iso(berlinTime(2026, 7, 1, 19))).toBe('2026-07-01T17:00:00.000Z');
  });

  it('rolls over the end of a month', () => {
    expect(iso(berlinTime(2026, 12, 32, 19))).toBe('2027-01-01T18:00:00.000Z');
  });
});

describe('resizeWindow (hack/claim-change.py window)', () => {
  it('evening: today 19:00-22:00 Berlin before 22:00', () => {
    const w = resizeWindow(
      'evening',
      undefined,
      new Date('2026-12-20T16:53:00Z'),
    );
    expect(iso(w?.start)).toBe('2026-12-20T18:00:00.000Z');
    expect(iso(w?.end)).toBe('2026-12-20T21:00:00.000Z');
  });

  it('evening: inside the window it is still today', () => {
    const w = resizeWindow(
      'evening',
      undefined,
      new Date('2026-12-20T20:30:00Z'),
    );
    expect(iso(w?.start)).toBe('2026-12-20T18:00:00.000Z');
  });

  it('evening: from 22:00 Berlin on it is tomorrow', () => {
    const w = resizeWindow(
      'evening',
      undefined,
      new Date('2026-12-20T21:00:00Z'),
    );
    expect(iso(w?.start)).toBe('2026-12-21T18:00:00.000Z');
    expect(iso(w?.end)).toBe('2026-12-21T21:00:00.000Z');
  });

  it('now: 24 hours from the request', () => {
    const w = resizeWindow('now', undefined, new Date('2026-12-20T16:53:00Z'));
    expect(iso(w?.end)).toBe('2026-12-21T16:53:00.000Z');
  });

  it('at: 24 hours from the chosen time; without an offset it is Berlin time', () => {
    const now = new Date('2026-12-20T16:53:00Z');
    expect(
      iso(resizeWindow('at', '2026-12-22T07:00:00.000Z', now)?.start),
    ).toBe('2026-12-22T07:00:00.000Z');
    const w = resizeWindow('at', '2026-12-22T08:30', now);
    expect(iso(w?.start)).toBe('2026-12-22T07:30:00.000Z');
    expect(iso(w?.end)).toBe('2026-12-23T07:30:00.000Z');
  });

  it('none, at without a time, or nonsense: no window', () => {
    const now = new Date();
    expect(resizeWindow('none', undefined, now)).toBeUndefined();
    expect(resizeWindow('at', undefined, now)).toBeUndefined();
    expect(resizeWindow('at', 'tomorrow', now)).toBeUndefined();
  });
});

describe('sizes', () => {
  it('reads machinery infoFields and names the size', () => {
    const c = currentSize({
      CPU: '16',
      Memory: '24576',
      Disk: '200',
      VMID: '112',
    });
    expect(c).toEqual({ cpu: 16, memory: 24576, disk: 200 });
    expect(sizeName(c)).toBe('xlarge');
    expect(sizeName({ cpu: 6, memory: 12288 })).toBeUndefined();
    expect(currentSize({ VMID: '112' })).toBeUndefined();
    expect(currentSize(undefined)).toBeUndefined();
  });

  it('never shrinks the disk', () => {
    expect(targetSize('medium', { disk: 200 })).toEqual({
      cpu: 4,
      memory: 8192,
      disk: 200,
    });
    expect(targetSize('large', { disk: 64 })?.disk).toBe(100);
    expect(targetSize('huge')).toBeUndefined();
  });
});

describe('formatting', () => {
  it('names the day, date and time in Berlin', () => {
    expect(formatBerlin(new Date('2026-12-20T18:00:00Z'))).toBe(
      'Sun, 20 Dec 2026, 19:00',
    );
    expect(
      formatWindow({
        start: new Date('2026-12-20T18:00:00Z'),
        end: new Date('2026-12-20T21:00:00Z'),
      }),
    ).toBe('Sun, 20 Dec 2026, 19:00 – 22:00');
  });
});

describe('summarize', () => {
  const now = new Date('2026-12-20T16:53:00Z');
  const proxmox = {
    kind: 'NativeProxmoxVM',
    name: 'sthings-dev-vm',
    infoFields: { CPU: '16', Memory: '24576', Disk: '200' },
  };

  it('waits for a VM and a size', () => {
    expect(summarize({ size: 'medium' }, now)).toBeUndefined();
    expect(summarize({ name: 'x' }, now)).toBeUndefined();
  });

  it('shows current -> new, the kept disk and the concrete restart window', () => {
    const s = summarize(
      { ...proxmox, size: 'medium', reboot: 'evening' },
      now,
    )!;
    expect(s.unchanged).toBe(false);
    expect(s.change).toBe(
      'sthings-dev-vm: xlarge (16 CPU / 24 GiB / 200 GB) → medium (4 CPU / 8 GiB / 200 GB)',
    );
    expect(s.notes).toContain(
      'The disk stays at 200 GB: a disk never shrinks.',
    );
    expect(s.restart).toBe(
      'The VM is restarted and its filesystems grown on Sun, 20 Dec 2026, 19:00 – 22:00, Europe/Berlin time. ' +
        'If the pull request is merged after Sun, 20 Dec 2026, 22:00, nothing runs in the VM.',
    );
    expect(s.line).toContain(
      '; run Sun, 20 Dec 2026, 19:00 – 22:00 if sent before Sun, 20 Dec 2026, 22:00, else Mon, 21 Dec 2026, 19:00 – 22:00',
    );
  });

  it('evening inside the window: says how many minutes are left for the merge', () => {
    const s = summarize(
      { ...proxmox, size: 'medium', reboot: 'evening' },
      new Date('2026-12-20T20:55:00Z'),
    )!;
    expect(s.restart).toContain(
      "tonight's window is already open and ends at Sun, 20 Dec 2026, 22:00",
    );
    expect(s.restart).toContain('Only 5 min are left for the merge');
    expect(
      summarize(
        { ...proxmox, size: 'medium', reboot: 'evening' },
        new Date('2026-12-20T18:30:00Z'),
      )!.restart,
    ).toContain('Only 2 h 30 min are left');
  });

  it('now: says by when the merge has to happen', () => {
    const s = summarize({ ...proxmox, size: 'large', reboot: 'now' }, now)!;
    expect(s.restart).toContain(
      'right after the merge (if merged by Mon, 21 Dec 2026, 17:53)',
    );
  });

  it("none on Proxmox: CPU and memory wait for the user's own restart", () => {
    const s = summarize({ ...proxmox, size: 'large', reboot: 'none' }, now)!;
    expect(s.restart).toContain('apply only after you restart the VM');
    expect(s.line).toContain('; no run');
  });

  it('vSphere: no restart by the run, but a power cycle by the provider', () => {
    const s = summarize(
      {
        kind: 'NativeVsphereVM',
        name: 'v',
        infoFields: { CPU: '2', Memory: '4096', Disk: '40' },
        size: 'medium',
        reboot: 'evening',
      },
      now,
    )!;
    expect(s.restart.startsWith('The filesystems are grown on')).toBe(true);
    expect(s.notes.join(' ')).toContain('powers the VM off and on');
  });

  it('same size: nothing happens', () => {
    const s = summarize(
      { ...proxmox, size: 'xlarge', reboot: 'evening' },
      now,
    )!;
    expect(s.unchanged).toBe(true);
    expect(s.restart).toContain('opens no pull request');
    expect(s.line).toBe('sthings-dev-vm already is xlarge: no change');
  });

  it('without infoFields: only the new size', () => {
    const s = summarize(
      { kind: 'NativeProxmoxVM', name: 'x', size: 'small', reboot: 'evening' },
      now,
    )!;
    expect(s.change).toBe(
      'x: current size unknown → small (2 CPU / 4 GiB / 40 GB)',
    );
    expect(s.unchanged).toBe(false);
    expect(s.notes[0]).toContain('does not report the current size');
  });
});
