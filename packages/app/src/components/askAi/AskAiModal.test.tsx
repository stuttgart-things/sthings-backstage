import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import {
  mockApis,
  renderInTestApp,
  TestApiProvider,
} from '@backstage/test-utils';
import { configApiRef } from '@backstage/core-plugin-api';
import { entityRouteRef } from '@backstage/plugin-catalog-react';
import { ragAiApiRef } from '@roadiehq/rag-ai';
import { AskAiDialog, readPinnedQuestions } from './AskAiModal';

type Chunk = { event: string; data: string; type: 'event' };

function ragApiReturning(chunks: Chunk[]) {
  const ask = jest.fn(async function* fake() {
    for (const chunk of chunks) yield chunk;
  });
  return { ask };
}

const pinnedConfig = {
  ragAi: {
    pinnedQuestions: [
      {
        question: 'How many VMs are in the catalog?',
        link: {
          title: 'All VMs in the catalog',
          url: '/catalog?filters[kind]=resource&filters[type]=vm',
        },
      },
      { question: 'Who owns the developer portal?' },
    ],
  },
};

async function renderDialog(configData: object, ragApi = ragApiReturning([])) {
  await renderInTestApp(
    <TestApiProvider
      apis={[
        [configApiRef, mockApis.config({ data: configData })],
        [ragAiApiRef, ragApi],
      ]}
    >
      <AskAiDialog title="Ask AI" open onClose={() => {}} />
    </TestApiProvider>,
    { mountedRoutes: { '/catalog/:namespace/:kind/:name': entityRouteRef } },
  );
  return ragApi;
}

describe('AskAiDialog', () => {
  it('renders a chip per pinned question', async () => {
    await renderDialog(pinnedConfig);
    expect(
      screen.getByRole('button', { name: 'How many VMs are in the catalog?' }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Who owns the developer portal?' }),
    ).toBeInTheDocument();
  });

  it('asks the pinned question live and shows its link', async () => {
    const ragApi = await renderDialog(
      pinnedConfig,
      ragApiReturning([
        { event: 'response', data: 'There are **3** VMs.', type: 'event' },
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

    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', {
          name: 'How many VMs are in the catalog?',
        }),
      );
    });

    expect(ragApi.ask).toHaveBeenCalledTimes(1);
    expect(ragApi.ask).toHaveBeenCalledWith(
      'How many VMs are in the catalog?',
      'all',
    );
    const link = await screen.findByRole('link', {
      name: /All VMs in the catalog/,
    });
    expect(link).toHaveAttribute(
      'href',
      '/catalog?filters[kind]=resource&filters[type]=vm',
    );
    expect(await screen.findByText('3')).toBeInTheDocument();
    expect(screen.getByLabelText('Ask the LLM')).toHaveValue(
      'How many VMs are in the catalog?',
    );
    await waitFor(() => expect(screen.getAllByText(/vm-a/)).toHaveLength(1));
  });

  it('shows no link for a pinned question without one', async () => {
    const ragApi = await renderDialog(pinnedConfig);
    await act(async () => {
      fireEvent.click(
        screen.getByRole('button', { name: 'Who owns the developer portal?' }),
      );
    });
    expect(ragApi.ask).toHaveBeenCalledWith(
      'Who owns the developer portal?',
      'all',
    );
    await waitFor(() =>
      expect(
        screen.queryByRole('link', { name: /All VMs in the catalog/ }),
      ).not.toBeInTheDocument(),
    );
  });

  it('shows no chips without pinned questions', async () => {
    await renderDialog({ ragAi: { enabled: true } });
    expect(screen.queryByTestId('ask-ai-pinned')).not.toBeInTheDocument();
    expect(screen.getByLabelText('Ask the LLM')).toBeInTheDocument();
  });

  it('asks a typed question with ctrl+enter', async () => {
    const ragApi = await renderDialog({});
    const input = screen.getByLabelText('Ask the LLM');
    fireEvent.change(input, { target: { value: 'What is X?' } });
    await act(async () => {
      fireEvent.keyDown(input, { key: 'Enter', ctrlKey: true });
    });
    expect(ragApi.ask).toHaveBeenCalledWith('What is X?', 'all');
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

  it('returns nothing when unset', () => {
    expect(readPinnedQuestions(mockApis.config())).toEqual([]);
  });
});
