import { render, screen } from '@testing-library/react';
import { VmResizeSummary } from './VmResizeSummary';

const props = (formData: Record<string, unknown>, onChange = jest.fn()) =>
  ({
    onChange,
    formData: undefined,
    formContext: { formData },
    uiSchema: {},
    schema: { type: 'string' },
    idSchema: { $id: 'root_summary' },
    rawErrors: [],
    required: false,
  }) as any;

describe('VmResizeSummary', () => {
  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-12-20T16:53:00Z'));
  });
  afterEach(() => jest.useRealTimers());

  it('asks for a VM and a size first', () => {
    render(<VmResizeSummary {...props({})} />);
    expect(screen.getByText(/Pick a VM and a size/)).toBeInTheDocument();
  });

  it('warns with current -> new size and the restart date, and stores the line', () => {
    const onChange = jest.fn();
    render(
      <VmResizeSummary
        {...props(
          {
            claim: {
              kind: 'NativeProxmoxVM',
              name: 'sthings-dev-vm',
              infoFields: { CPU: '16', Memory: '24576', Disk: '200' },
            },
            size: 'medium',
            reboot: 'evening',
          },
          onChange,
        )}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'sthings-dev-vm: xlarge (16 CPU / 24 GiB / 200 GB) → medium (4 CPU / 8 GiB / 200 GB)',
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sun, 20 Dec 2026, 19:00 – 22:00',
    );
    expect(onChange).toHaveBeenCalledWith(expect.stringContaining('→ medium'));
  });

  it('reads a claim stored as a JSON string', () => {
    render(
      <VmResizeSummary
        {...props({
          claim: JSON.stringify({ kind: 'NativeProxmoxVM', name: 'vm1' }),
          size: 'small',
          reboot: 'none',
        })}
      />,
    );
    expect(screen.getByRole('alert')).toHaveTextContent(
      'vm1: current size unknown → small',
    );
  });

  it('same size: a note, not a warning', () => {
    render(
      <VmResizeSummary
        {...props({
          claim: {
            kind: 'NativeProxmoxVM',
            name: 'vm1',
            infoFields: { CPU: '2', Memory: '4096', Disk: '40' },
          },
          size: 'small',
          reboot: 'evening',
        })}
      />,
    );
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByRole('status')).toHaveTextContent(
      'opens no pull request',
    );
  });
});
