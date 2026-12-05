import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import {
  mockApis,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { ragAiApiRef } from '@roadiehq/rag-ai';
import { AskAiDialog, readPinnedQuestions, relatedContext } from './AskAiModal';

type Chunk = { event: string; data: string; type: 'event' };
type RagApi = { ask: jest.Mock };

const response = (data: string): Chunk => ({
  event: 'response',
  data,
  type: 'event',
});

function ragApiReturning(chunks: Chunk[]): RagApi {
  return {
    ask: jest.fn(async function* fake() {
      for (const chunk of chunks) yield chunk;
    }),
  };
}

const VM_QUESTION = 'How many VMs are in the catalog?';
const OWNER_QUESTION = 'Who owns the developer portal?';
const VM_LINK = '/catalog?filters[kind]=resource&filters[type]=vm';

const pinnedConfig = {
  app: { baseUrl: 'http://localhost:3000' },
  ragAi: {
    pinnedQuestions: [
      {
        question: VM_QUESTION,
        link: { title: 'All VMs in the catalog', url: VM_LINK },
      },
      { question: OWNER_QUESTION },
    ],
  },
};

async function renderDialog(
  configData: object,
  ragApi: RagApi = ragApiReturning([response('ok')]),
  onClose = jest.fn(),
) {
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [configApiRef, mockApis.config({ data: configData })],
        [ragAiApiRef, ragApi],
      ]}
    >
      <AskAiDialog title="Ask AI" open onClose={onClose} />
    </TestApiProvider>,
    { mountedRoutes: { '/catalog/:namespace/:kind/:name': entityRouteRef } },
  );
  return { ragApi, onClose };
}

async function click(element: HTMLElement) {
  await act(async () => {
    fireEvent.click(element);
  });
}

const chip = (name: string) => screen.getByRole('button', { name });

describe('AskAiDialog', () => {
  it('renders a chip per pinned question', async () => {
    await renderDialog(pinnedConfig);
    expect(chip(VM_QUESTION)).toBeInTheDocument();
    expect(chip(OWNER_QUESTION)).toBeInTheDocument();
  });

  it('asks the pinned question live and shows its link', async () => {
    const { ragApi } = await renderDialog(
      pinnedConfig,
      ragApiReturning([
        response('There are **3** VMs.'),
        {
          event: 'embeddings',
          data: JSON.stringify([
            { content: 'x', metadata: { entityRef: 'resource:default/vm-a' } },
            { content: 'y', metadata: { entityRef: 'resource:default/vm-a' } },
          ]),
          type: 'event',
        },
      ]),
    );

    await click(chip(VM_QUESTION));

    expect(ragApi.ask).toHaveBeenCalledTimes(1);
    expect(ragApi.ask).toHaveBeenCalledWith(VM_QUESTION, 'all');
    const link = await screen.findByRole('link', {
      name: /All VMs in the catalog/,
    });
    expect(link).toHaveAttribute('href', VM_LINK);
    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.getByLabelText('Ask the LLM')).toHaveValue(VM_QUESTION);
    expect(chip(VM_QUESTION)).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(screen.getAllByText(/vm-a/)).toHaveLength(1));
  });

  it('shows no link for a pinned question without one', async () => {
    const { ragApi } = await renderDialog(pinnedConfig);
    await click(chip(OWNER_QUESTION));
    expect(ragApi.ask).toHaveBeenCalledWith(OWNER_QUESTION, 'all');
    // Wait until the answer is there, so a link would have rendered too.
    expect(await screen.findByText('ok')).toBeInTheDocument();
    expect(chip(OWNER_QUESTION)).toHaveAttribute('aria-pressed', 'true');
    expect(
      screen.queryByRole('link', { name: /All VMs in the catalog/ }),
    ).not.toBeInTheDocument();
  });

  it('keeps the link of a pinned question that is typed', async () => {
    await renderDialog(pinnedConfig);
    const input = screen.getByLabelText('Ask the LLM');
    fireEvent.change(input, { target: { value: `  ${VM_QUESTION} ` } });
    await click(screen.getByRole('button', { name: 'Ask' }));
    expect(
      await screen.findByRole('link', { name: /All VMs in the catalog/ }),
    ).toBeInTheDocument();
  });

  it('closes the dialog when the pinned link is clicked', async () => {
    const { onClose } = await renderDialog(pinnedConfig);
    await click(chip(VM_QUESTION));
    await click(
      await screen.findByRole('link', { name: /All VMs in the catalog/ }),
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows no chips without pinned questions', async () => {
    await renderDialog({ ragAi: { enabled: true } });
    expect(screen.queryByTestId('ask-ai-pinned')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Ask the LLM')).toBeInTheDocument();
  });

  it('asks a typed question with ctrl+enter', async () => {
    const { ragApi } = await renderDialog({});
    const input = screen.getByLabelText('Ask the LLM');
    fireEvent.change(input, { target: { value: 'What is X?' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    });
    expect(ragApi.ask).toHaveBeenCalledWith('What is X?', 'all');
  });

  it('disables Ask and the chips while an answer streams', async () => {
    let finish: () => void = () => {};
    const ragApi = {
      ask: jest.fn(async function* slow() {
        await new Promise<void>(resolve => {
          finish = resolve;
        });
        yield response('done');
      }),
    };
    await renderDialog(pinnedConfig, ragApi);
    await click(chip(OWNER_QUESTION));
    expect(screen.getByRole('button', { name: 'Ask' })).toBeDisabled();
    expect(chip(VM_QUESTION)).toHaveAttribute('aria-disabled', 'true');
    await act(async () => finish());
    expect(await screen.findByText('done')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ask' })).toBeEnabled();
  });

  it('drops the rest of a stream when the dialog was closed meanwhile', async () => {
    let finish: () => void = () => {};
    const ragApi = {
      ask: jest.fn(async function* slow() {
        await new Promise<void>(resolve => {
          finish = resolve;
        });
        yield response('stale answer');
      }),
    };
    const { onClose } = await renderDialog(pinnedConfig, ragApi);
    await click(chip(VM_QUESTION));
    await click(screen.getByRole('button', { name: 'close' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    await act(async () => finish());
    expect(screen.queryByText('stale answer')).not.toBeInTheDocument();
  });

  it('resets question, source and pin on close', async () => {
    const { onClose } = await renderDialog(pinnedConfig);
    await click(chip(VM_QUESTION));
    expect(await screen.findByText('ok')).toBeInTheDocument();
    await click(screen.getByRole('button', { name: 'close' }));
    expect(onClose).toHaveBeenCalled();
    expect(screen.getByLabelText('Ask the LLM')).toHaveValue('');
    expect(screen.queryByText('ok')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: /All VMs in the catalog/ }),
    ).not.toBeInTheDocument();
    expect(chip(VM_QUESTION)).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows error and message events as a warning', async () => {
    await renderDialog(
      pinnedConfig,
      ragApiReturning([
        { event: 'message', data: 'No response received', type: 'event' },
      ]),
    );
    await click(chip(OWNER_QUESTION));
    expect(await screen.findByText(/No response received/)).toBeInTheDocument();
  });

  it('shows a warning when ask throws', async () => {
    const ragApi = {
      ask: jest.fn(async function* broken() {
        yield* [];
        throw new Error('boom');
      }),
    };
    await renderDialog(pinnedConfig, ragApi);
    await click(chip(OWNER_QUESTION));
    expect(
      await screen.findByText(/Failed to complete query: boom/),
    ).toBeInTheDocument();
  });

  it('warns when the stream ends without an answer', async () => {
    await renderDialog(pinnedConfig, ragApiReturning([]));
    await click(chip(OWNER_QUESTION));
    expect(await screen.findByText(/No answer received/)).toBeInTheDocument();
  });

  it('lists related TechDocs and the embedded snippets', async () => {
    await renderDialog(
      pinnedConfig,
      ragApiReturning([
        response('see docs'),
        {
          event: 'embeddings',
          data: JSON.stringify([
            {
              content: 'snippet one',
              metadata: {
                entityRef: 'component:default/portal',
                title: 'Getting started',
                location: 'getting-started/',
              },
            },
          ]),
          type: 'event',
        },
      ]),
    );
    await click(chip(OWNER_QUESTION));
    const doc = await screen.findByRole('link', { name: /Getting started/ });
    expect(doc).toHaveAttribute(
      'href',
      'http://localhost:3000/docs/default/component/portal/getting-started/',
    );
    expect(screen.getByText(/Embedded snippets \(1\)/)).toBeInTheDocument();
    expect(screen.getByTestId('ask-ai-snippet')).toHaveTextContent(
      'snippet one',
    );
  });
});

describe('readPinnedQuestions', () => {
  it('skips entries without a question and incomplete links', () => {
    const config = mockApis.config({
      data: {
        ragAi: {
          pinnedQuestions: [
            { question: '  ' },
            { question: 'Q', link: { title: 'only a title' } },
          ],
        },
      },
    });
    expect(readPinnedQuestions(config)).toEqual([
      { question: 'Q', link: undefined },
    ]);
  });

  it('drops links that are neither app paths nor http(s)', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    const config = mockApis.config({
      data: {
        ragAi: {
          pinnedQuestions: [
            { question: 'A', link: { title: 'x', url: 'ftp://example.com/x' } },
            { question: 'B', link: { title: 'y', url: 'catalog' } },
            { question: 'C', link: { title: 'z', url: 'https://example.com' } },
            { question: 'D', link: { title: 'w', url: '/docs' } },
          ],
        },
      },
    });
    expect(readPinnedQuestions(config)).toEqual([
      { question: 'A' },
      { question: 'B' },
      { question: 'C', link: { title: 'z', url: 'https://example.com' } },
      { question: 'D', link: { title: 'w', url: '/docs' } },
    ]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('returns nothing when unset', () => {
    expect(readPinnedQuestions(mockApis.config())).toEqual([]);
  });
});

describe('relatedContext', () => {
  it('tolerates invalid JSON', () => {
    expect(relatedContext('nope', '/docs')).toEqual({
      entityRefs: [],
      techDocs: [],
      snippets: [],
    });
  });
});
