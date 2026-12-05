import {
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Accordion,
  AccordionDetails,
  AccordionSummary,
  Box,
  Button,
  Chip,
  Dialog,
  DialogContent,
  DialogTitle,
  FormControl,
  Grid,
  IconButton,
  InputLabel,
  List,
  ListItem,
  MenuItem,
  Select,
  TextField,
  Typography,
  makeStyles,
} from '@material-ui/core';
import AssistantIcon from '@material-ui/icons/Assistant';
import CloseIcon from '@material-ui/icons/Close';
import DescriptionIcon from '@material-ui/icons/Description';
import ExpandMoreIcon from '@material-ui/icons/ExpandMore';
import LaunchIcon from '@material-ui/icons/Launch';
import {
  Link,
  MarkdownContent,
  Progress,
  SidebarItem,
  WarningPanel,
} from '@backstage/core-components';
import {
  ConfigApi,
  configApiRef,
  IconComponent,
  useApi,
} from '@backstage/core-plugin-api';
import { parseEntityRef } from '@backstage/catalog-model';
import { EntityRefLink } from '@backstage/plugin-catalog-react';
import { ragAiApiRef } from '@roadiehq/rag-ai';

/**
 * Own "Ask AI" modal on top of Roadie's exported RagAiApi (ragAiApiRef).
 * Roadie's SidebarRagModal only takes title/hotkey/icon, so it cannot show
 * suggested questions; this one adds chips from ragAi.pinnedQuestions and
 * otherwise mirrors it: question box, source select, streamed markdown
 * answer, related entities, related TechDocs and the embedded snippets.
 */

export type PinnedQuestion = {
  question: string;
  link?: { title: string; url: string };
};

// Same sources as Roadie's QuestionBox; ai.supportedSources on the backend.
const SOURCES = [
  { value: 'all', label: 'All' },
  { value: 'catalog', label: 'Catalog' },
  { value: 'tech-docs', label: 'TechDocs' },
];

const ALLOWED_URL = /^(\/|https?:\/\/)/;

/**
 * ragAi.pinnedQuestions; entries without a question are skipped, links
 * without title or with a url that is neither app-relative (/...) nor
 * http(s) are dropped.
 */
export function readPinnedQuestions(config: ConfigApi): PinnedQuestion[] {
  const entries = config.getOptionalConfigArray('ragAi.pinnedQuestions') ?? [];
  return entries.flatMap(entry => {
    const question = entry.getOptionalString('question')?.trim();
    if (!question) return [];
    const title = entry.getOptionalString('link.title');
    const url = entry.getOptionalString('link.url');
    if (url && !ALLOWED_URL.test(url)) {
      // eslint-disable-next-line no-console
      console.warn(
        `ragAi.pinnedQuestions: ignoring link "${url}" of "${question}" (must start with / or http(s)://)`,
      );
      return [{ question }];
    }
    return [{ question, link: title && url ? { title, url } : undefined }];
  });
}

type Embedding = {
  content?: string;
  metadata?: { entityRef?: string; title?: string; location?: string };
};

export type TechDocLink = { title: string; url: string };

export type RelatedContext = {
  entityRefs: string[];
  techDocs: TechDocLink[];
  snippets: string[];
};

const EMPTY_CONTEXT: RelatedContext = {
  entityRefs: [],
  techDocs: [],
  snippets: [],
};

/**
 * Roadie's EmbeddingsView logic: entities from metadata.entityRef, TechDocs
 * pages from title + location + entityRef under app.baseUrl +
 * ai.techDocsPath (default /docs), snippets from content.
 */
export function relatedContext(
  embeddingsJson: string,
  techDocsBaseUrl: string,
): RelatedContext {
  let embeddings: Embedding[];
  try {
    const parsed = JSON.parse(embeddingsJson);
    embeddings = Array.isArray(parsed) ? parsed : [];
  } catch {
    return EMPTY_CONTEXT;
  }
  const entityRefs = new Set<string>();
  const techDocs = new Map<string, TechDocLink>();
  const snippets: string[] = [];
  for (const e of embeddings) {
    const { entityRef, title, location } = e?.metadata ?? {};
    if (typeof entityRef === 'string' && entityRef) {
      entityRefs.add(entityRef);
      if (title && typeof location === 'string') {
        try {
          const ref = parseEntityRef(entityRef);
          const url = `${techDocsBaseUrl}/${ref.namespace}/${ref.kind}/${ref.name}/${location}`;
          if (!techDocs.has(url)) techDocs.set(url, { title, url });
        } catch {
          // unparsable ref: no TechDocs link
        }
      }
    }
    if (typeof e?.content === 'string' && e.content) snippets.push(e.content);
  }
  return {
    entityRefs: [...entityRefs],
    techDocs: [...techDocs.values()],
    snippets,
  };
}

const useStyles = makeStyles(theme => ({
  closeButton: {
    position: 'absolute',
    right: theme.spacing(1),
    top: theme.spacing(1),
    color: theme.palette.grey[500],
  },
  chips: {
    display: 'flex',
    flexWrap: 'wrap',
    gap: theme.spacing(1),
    marginTop: theme.spacing(1),
  },
  iconLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
  },
  snippet: {
    fontSize: '75%',
    overflowX: 'auto',
    '& pre': { wordWrap: 'anywhere', whiteSpace: 'normal' },
  },
}));

type AskAiDialogProps = {
  title: string;
  open: boolean;
  onClose: () => void;
};

const TITLE_ID = 'ask-ai-dialog-title';

export const AskAiDialog = ({ title, open, onClose }: AskAiDialogProps) => {
  const classes = useStyles();
  const ragApi = useApi(ragAiApiRef);
  const config = useApi(configApiRef);
  const pinned = useMemo(() => readPinnedQuestions(config), [config]);
  const techDocsBaseUrl = useMemo(
    () =>
      (config.getOptionalString('app.baseUrl') ?? '') +
      (config.getOptionalString('ai.techDocsPath') ?? '/docs'),
    [config],
  );

  const [question, setQuestion] = useState('');
  const [source, setSource] = useState('all');
  const [thinking, setThinking] = useState(false);
  const [answer, setAnswer] = useState('');
  const [related, setRelated] = useState<RelatedContext>(EMPTY_CONTEXT);
  const [warning, setWarning] = useState<string>();
  const [activePin, setActivePin] = useState<PinnedQuestion>();
  // Each ask gets an id; chunks of an older, still streaming ask are dropped.
  const requestId = useRef(0);

  const clearResult = useCallback(() => {
    requestId.current += 1;
    setThinking(false);
    setAnswer('');
    setRelated(EMPTY_CONTEXT);
    setWarning(undefined);
    setActivePin(undefined);
  }, []);

  const ask = useCallback(
    async (text: string) => {
      const q = text.trim();
      if (!q) return;
      clearResult();
      const id = requestId.current;
      // A typed question equal to a pinned one keeps that pin's link.
      setActivePin(pinned.find(p => p.question === q));
      setThinking(true);
      let gotAnswer = false;
      let gotWarning = false;
      const warn = (message: string) => {
        gotWarning = true;
        setWarning(message);
      };
      try {
        for await (const chunk of ragApi.ask(q, source)) {
          if (id !== requestId.current) return;
          switch (chunk.event) {
            case 'response':
              if (chunk.data) gotAnswer = true;
              setAnswer(value => value + chunk.data);
              break;
            case 'embeddings':
              setRelated(relatedContext(chunk.data, techDocsBaseUrl));
              break;
            // Roadie's client yields 'message' when the backend sent no body.
            case 'error':
            case 'message':
              warn(chunk.data);
              break;
            default:
              // 'usage' and anything newer: nothing to show.
              break;
          }
        }
      } catch (e) {
        if (id !== requestId.current) return;
        warn(`Failed to complete query: ${(e as Error).message}`);
      }
      if (id !== requestId.current) return;
      if (!gotAnswer && !gotWarning) warn('No answer received from the LLM.');
      setThinking(false);
    },
    [ragApi, source, pinned, techDocsBaseUrl, clearResult],
  );

  const handleClose = () => {
    clearResult();
    setQuestion('');
    setSource('all');
    onClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter' && !thinking) ask(question);
  };

  const askPinned = (pin: PinnedQuestion) => {
    setQuestion(pin.question);
    ask(pin.question);
  };

  const { entityRefs, techDocs, snippets } = related;

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      fullWidth
      maxWidth="lg"
      aria-labelledby={TITLE_ID}
    >
      <DialogTitle id={TITLE_ID}>
        <Typography variant="h6" component="span">
          {title}
        </Typography>
        <IconButton
          aria-label="close"
          className={classes.closeButton}
          onClick={handleClose}
        >
          <CloseIcon />
        </IconButton>
      </DialogTitle>
      <DialogContent>
        {pinned.length > 0 && (
          <Box className={classes.chips} data-testid="ask-ai-pinned">
            {pinned.map((pin, i) => {
              const active = activePin === pin;
              return (
                <Chip
                  key={`${i}-${pin.question}`}
                  label={pin.question}
                  clickable
                  disabled={thinking}
                  aria-pressed={active}
                  color={active ? 'primary' : 'default'}
                  variant={active ? 'default' : 'outlined'}
                  onClick={() => askPinned(pin)}
                />
              );
            })}
          </Box>
        )}
        <Grid container spacing={1} alignItems="center">
          <Grid item xs={11}>
            <TextField
              // Opening the dialog is a request to type a question (as in Roadie).
              // eslint-disable-next-line jsx-a11y/no-autofocus
              autoFocus
              multiline
              minRows={1}
              fullWidth
              variant="outlined"
              margin="normal"
              label={question ? 'ctrl+enter to ask' : 'Ask the LLM'}
              placeholder="What would you like to know?"
              value={question}
              onChange={e => setQuestion(e.target.value)}
              onKeyDown={handleKeyDown}
              inputProps={{ 'aria-label': 'Ask the LLM' }}
            />
          </Grid>
          <Grid item xs={1}>
            <Button
              variant="outlined"
              size="large"
              fullWidth
              disabled={thinking}
              onClick={() => ask(question)}
            >
              Ask
            </Button>
          </Grid>
          <Grid item xs={12}>
            <FormControl variant="outlined" fullWidth margin="dense">
              <InputLabel id="ask-ai-source">Source</InputLabel>
              <Select
                labelId="ask-ai-source"
                label="Source"
                value={source}
                onChange={e => setSource(e.target.value as string)}
              >
                {SOURCES.map(s => (
                  <MenuItem key={s.value} value={s.value}>
                    {s.label}
                  </MenuItem>
                ))}
              </Select>
            </FormControl>
          </Grid>
        </Grid>

        {activePin?.link && (
          <Box mt={2}>
            <Link
              to={activePin.link.url}
              className={classes.iconLink}
              onClick={handleClose}
            >
              <LaunchIcon fontSize="small" />
              {activePin.link.title}
            </Link>
          </Box>
        )}
        {warning && (
          <Box mt={2}>
            <WarningPanel severity="warning" message={warning} />
          </Box>
        )}
        {thinking && !answer && !warning && (
          <Box p={6}>
            <Progress />
          </Box>
        )}
        <Box aria-live="polite" data-testid="ask-ai-answer">
          {answer && (
            <Box py={3}>
              <Typography variant="h6">Response</Typography>
              <MarkdownContent content={answer} linkTarget="_blank" />
            </Box>
          )}
        </Box>
        {entityRefs.length > 0 && (
          <Box py={1}>
            <Typography variant="h6">Related Entities</Typography>
            {/* A link click navigates in the app: close the dialog so it shows. */}
            <List
              dense
              onClick={e => {
                if ((e.target as HTMLElement).closest('a')) handleClose();
              }}
            >
              {entityRefs.map(ref => (
                <ListItem key={ref}>
                  <EntityRefLink entityRef={ref} defaultKind="Component" />
                </ListItem>
              ))}
            </List>
          </Box>
        )}
        {techDocs.length > 0 && (
          <Box py={1}>
            <Typography variant="h6">Related TechDocs</Typography>
            <List dense>
              {techDocs.map(doc => (
                <ListItem key={doc.url}>
                  <Link
                    to={doc.url}
                    className={classes.iconLink}
                    onClick={handleClose}
                  >
                    <DescriptionIcon fontSize="small" />
                    {doc.title}
                  </Link>
                </ListItem>
              ))}
            </List>
          </Box>
        )}
        {snippets.length > 0 && (
          <Accordion>
            <AccordionSummary expandIcon={<ExpandMoreIcon />}>
              <Typography>Embedded snippets ({snippets.length})</Typography>
            </AccordionSummary>
            <AccordionDetails>
              <Box>
                <Typography variant="subtitle2">
                  These are the snippets sent to the LLM with the question.
                </Typography>
                {snippets.map((snippet, i) => (
                  <div
                    key={i}
                    className={classes.snippet}
                    data-testid="ask-ai-snippet"
                  >
                    <pre>{snippet}</pre>
                  </div>
                ))}
              </Box>
            </AccordionDetails>
          </Accordion>
        )}
      </DialogContent>
    </Dialog>
  );
};

type SidebarAskAiProps = {
  title?: string;
  icon?: IconComponent;
};

/**
 * Sidebar entry plus dialog, like Roadie's SidebarRagModal; ctrl+, opens it
 * (Roadie's default hotkey).
 */
export const SidebarAskAi = ({
  title = 'Ask AI',
  icon = AssistantIcon,
}: SidebarAskAiProps) => {
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.ctrlKey && !e.altKey && !e.metaKey && e.key === ',') {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  return (
    <>
      <SidebarItem icon={icon} text={title} onClick={() => setOpen(true)} />
      <AskAiDialog title={title} open={open} onClose={() => setOpen(false)} />
    </>
  );
};
