/**
 * The Markdown of an order's usage text ("How to use").
 *
 * GFM, because the templates' texts use tables, but not through
 * core-components' `MarkdownContent`: that renders raw HTML for gfm
 * (rehype-raw), and it has no copy button on code blocks. Here is no
 * rehype-raw, so react-markdown shows HTML in the text as text. Keep it so:
 * the text comes from templates and order values.
 *
 * @packageDocumentation
 */
import { ComponentProps, ReactNode } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { CodeSnippet, CopyTextButton, Link } from '@backstage/core-components';
import { makeStyles } from '@material-ui/core/styles';

const useStyles = makeStyles(theme => ({
  root: {
    overflowWrap: 'anywhere',
    '& a': { color: theme.palette.primary.main },
    '& img': { maxWidth: '100%' },
    '& table': { borderCollapse: 'collapse', width: '100%' },
    '& th, & td': {
      borderTop: `1px solid ${theme.palette.divider}`,
      borderBottom: `1px solid ${theme.palette.divider}`,
      padding: theme.spacing(1),
      textAlign: 'left',
      verticalAlign: 'top',
    },
    // Do not break the short keys ("Models") on a narrow screen.
    '& th, & td:first-child': { overflowWrap: 'break-word' },
  },
  table: { overflowX: 'auto' },
  code: {
    display: 'flex',
    alignItems: 'flex-start',
    margin: theme.spacing(2, 0),
    border: `1px solid ${theme.palette.divider}`,
    borderRadius: theme.shape.borderRadius,
    backgroundColor: theme.palette.background.default,
    // Long lines scroll in here instead of widening the card.
    '& > :first-child': { flex: 1, minWidth: 0 },
    '& pre': { margin: 0, overflowWrap: 'normal' },
    '& button svg': { width: 16, height: 16 },
  },
}));

/** A node of the parsed text, as far as it is read here. */
interface TextNode {
  value?: string;
  children?: unknown[];
}

function textOf(node: unknown): string {
  const { value, children } = (node ?? {}) as TextNode;
  return value ?? (children ?? []).map(textOf).join('');
}

/** A code block with a button that copies exactly its code. */
function CodeBlock({ node }: { node: unknown }) {
  const classes = useStyles();
  const inner = (node as TextNode).children?.[0] as
    { properties?: { className?: unknown } } | undefined;
  const text = textOf(node).replace(/\n$/, '');
  const language =
    /language-(\S+)/.exec(String(inner?.properties?.className ?? ''))?.[1] ??
    'text';
  return (
    <div className={classes.code}>
      <CodeSnippet
        text={text}
        language={language}
        customStyle={{ background: 'transparent', padding: 12 }}
      />
      <CopyTextButton text={text} aria-label="Copy code" variant="tertiary" />
    </div>
  );
}

/** A table; one too wide for the card scrolls. */
function Table({ children }: { children?: ReactNode }) {
  const classes = useStyles();
  return (
    <div className={classes.table}>
      <table>{children}</table>
    </div>
  );
}

const components: ComponentProps<typeof ReactMarkdown>['components'] = {
  pre: ({ node }) => <CodeBlock node={node} />,
  table: ({ children }) => <Table>{children}</Table>,
  // A key/value table has an empty header row (`| | |`): no blank bar.
  thead: ({ node, children }) =>
    textOf(node).trim() ? <thead>{children}</thead> : null,
  // react-markdown turns an unsafe URL into `javascript:void(0)`, on which
  // Link throws: then the text without a link.
  a: ({ href, title, children }) =>
    href && !/^javascript:/i.test(href) ? (
      <Link to={href} title={title}>
        {children}
      </Link>
    ) : (
      <>{children}</>
    ),
};

export function UsageMarkdown({ content }: { content: string }) {
  const classes = useStyles();
  return (
    <ReactMarkdown
      className={classes.root}
      // A single ~ is "about" in these texts, not strikethrough.
      remarkPlugins={[[remarkGfm, { singleTilde: false }]]}
      components={components}
    >
      {content}
    </ReactMarkdown>
  );
}
