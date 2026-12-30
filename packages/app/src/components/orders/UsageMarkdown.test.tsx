import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderInTestApp } from '@backstage/test-utils';
import { UsageMarkdown } from './UsageMarkdown';

const writeText = jest.fn(async (_: string) => {});
jest.mock('react-use/esm/useCopyToClipboard', () => ({
  __esModule: true,
  default: () => [{}, writeText],
}));

/** The usage text of an LLMKey order (kcl xr-llm-key 0.1.0), rendered. */
const LLM_KEY = `LLM key **\`dev-llm-demo\`** (app).

**Do not send confidential data.** Requests go to OpenRouter, outside the
lab.

| | |
|---|---|
| API | \`https://llm.example.com/v1\` (OpenAI-compatible) |
| Models | \`chat-quality,embed-default\` |
| Budget | 5 US dollars in 30 days, then the key pauses until the period ends |

**Get the key.** Entry \`llm-keys/users/demo/dev-llm-demo\` in
[Vault](https://vault.example.com): log in with method **OIDC**, role \`developer\`.

\`\`\`bash
export VAULT_ADDR=https://vault.example.com
vault login -method=oidc role=developer
vault kv get -field=OPENAI_API_KEY llm-keys/users/demo/dev-llm-demo
\`\`\`

**Lost or leaked?** Order a new one:

\`\`\`bash
claims orders change ord-0123abcd -p rotation=<another number>
\`\`\`
`;

describe('UsageMarkdown', () => {
  beforeEach(() => writeText.mockClear());

  it('renders the key/value table of an LLMKey without its empty header', async () => {
    await renderInTestApp(<UsageMarkdown content={LLM_KEY} />);
    const table = await screen.findByRole('table');
    expect(
      within(table)
        .getAllByRole('row')
        .map(r => r.textContent),
    ).toEqual([
      'APIhttps://llm.example.com/v1 (OpenAI-compatible)',
      'Modelschat-quality,embed-default',
      'Budget5 US dollars in 30 days, then the key pauses until the period ends',
    ]);
    expect(within(table).queryByRole('columnheader')).toBeNull();
    expect(screen.getByText('Vault').closest('a')).toHaveAttribute(
      'href',
      'https://vault.example.com',
    );
  });

  it('keeps a header row with text', async () => {
    await renderInTestApp(
      <UsageMarkdown content={'| Name | Port |\n|---|---|\n| web | 80 |'} />,
    );
    expect(screen.getAllByRole('columnheader').map(h => h.textContent)).toEqual(
      ['Name', 'Port'],
    );
  });

  it('copies exactly the code of each block', async () => {
    await renderInTestApp(
      <UsageMarkdown
        content={`${LLM_KEY}\n\`\`\`\nno language <b>\n\n  indented\n\`\`\`\n\n    by indent\n`}
      />,
    );
    const buttons = await screen.findAllByRole('button', { name: 'Copy code' });
    buttons.forEach(b => fireEvent.click(b));
    await waitFor(() => expect(writeText).toHaveBeenCalledTimes(4));
    expect(writeText.mock.calls.map(c => c[0])).toEqual([
      'export VAULT_ADDR=https://vault.example.com\n' +
        'vault login -method=oidc role=developer\n' +
        'vault kv get -field=OPENAI_API_KEY llm-keys/users/demo/dev-llm-demo',
      'claims orders change ord-0123abcd -p rotation=<another number>',
      'no language <b>\n\n  indented',
      'by indent',
    ]);
  });

  it('shows raw HTML as text, also in a table', async () => {
    const { container } = await renderInTestApp(
      <UsageMarkdown
        content={[
          'Hi <b>bold</b> <img src=x onerror="alert(1)">',
          '',
          '<div id="block"><script>alert(2)</script></div>',
          '',
          '| a |',
          '|---|',
          '| <i>cell</i> |',
          '',
          '[bad](javascript:alert(3))',
        ].join('\n')}
      />,
    );
    await screen.findByRole('table');
    expect(container.querySelector('b, i, img, script, #block')).toBeNull();
    expect(container).toHaveTextContent('<b>bold</b> <img src=x onerror=');
    expect(container).toHaveTextContent('<script>alert(2)</script>');
    expect(container).toHaveTextContent('<i>cell</i>');
    expect(screen.getByText('bad').closest('a')).toBeNull();
  });

  it('leaves a single tilde alone', async () => {
    const { container } = await renderInTestApp(
      <UsageMarkdown content="takes ~5 minutes, ~10 on a busy day" />,
    );
    expect(container.querySelector('del')).toBeNull();
    expect(container).toHaveTextContent('takes ~5 minutes, ~10 on a busy day');
  });
});
