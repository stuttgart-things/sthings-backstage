import {
  KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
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
import { EntityRefLink } from '@backstage/plugin-catalog-react';
import { ragAiApiRef } from '@roadiehq/rag-ai';

/**
 * Own "Ask AI" modal on top of Roadie's exported RagAiApi (ragAiApiRef).
 * Roadie's SidebarRagModal only takes title/hotkey/icon, so it cannot show
 * suggested questions; this one adds chips from ragAi.pinnedQuestions and
 * otherwise mirrors it: question box, source select, streamed markdown
 * answer, related entities.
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

/** ragAi.pinnedQuestions; entries without a question are skipped. */
export function readPinnedQuestions(config: ConfigApi): PinnedQuestion[] {
  const entries = config.getOptionalConfigArray('ragAi.pinnedQuestions') ?? [];
  return entries.flatMap(entry => {
    const question = entry.getOptionalString('question')?.trim();
    if (!question) return [];
    const title = entry.getOptionalString('link.title');
    const url = entry.getOptionalString('link.url');
    return [{ question, link: title && url ? { title, url } : undefined }];
  });
}

function relatedEntityRefs(embeddingsJson: string): string[] {
  try {
    const embeddings = JSON.parse(embeddingsJson) as Array<{
      metadata?: { entityRef?: string };
    }>;
    const refs = embeddings
      .map(e => e?.metadata?.entityRef)
      .filter((ref): ref is string => typeof ref === 'string' && !!ref);
    return [...new Set(refs)];
  } catch {
    return [];
  }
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
  pinnedLink: {
    display: 'inline-flex',
    alignItems: 'center',
    gap: theme.spacing(0.5),
  },
}));

type AskAiDialogProps = {
  title: string;
  open: boolean;
  onClose: () => void;
};

export const AskAiDialog = ({ title, open, onClose }: AskAiDialogProps) => {
  const classes = useStyles();
  const ragApi = useApi(ragAiApiRef);
  const config = useApi(configApiRef);
  const pinned = useMemo(() => readPinnedQuestions(config), [config]);

  const [question, setQuestion] = useState('');
  const [source, setSource] = useState('all');
  const [thinking, setThinking] = useState(false);
  const [answer, setAnswer] = useState('');
  const [entityRefs, setEntityRefs] = useState<string[]>([]);
  const [warning, setWarning] = useState<string>();
  const [activePin, setActivePin] = useState<PinnedQuestion>();
  // Each ask gets an id; chunks of an older, still streaming ask are dropped.
  const requestId = useRef(0);

  const reset = useCallback(() => {
    requestId.current += 1;
    setThinking(false);
    setAnswer('');
    setEntityRefs([]);
    setWarning(undefined);
    setActivePin(undefined);
  }, []);

  const ask = useCallback(
    async (text: string, pin?: PinnedQuestion) => {
      const q = text.trim();
      if (!q) return;
      reset();
      const id = requestId.current;
      setActivePin(pin);
      setThinking(true);
      try {
        for await (const chunk of ragApi.ask(q, source)) {
          if (id !== requestId.current) return;
          switch (chunk.event) {
            case 'response':
              setAnswer(value => value + chunk.data);
              break;
            case 'embeddings':
              setEntityRefs(relatedEntityRefs(chunk.data));
              break;
            case 'error':
              setWarning(chunk.data);
              break;
            default:
              // 'usage' and anything newer: nothing to show.
              break;
          }
        }
      } catch (e) {
        if (id === requestId.current) {
          setWarning(`Failed to complete query: ${(e as Error).message}`);
        }
      }
      if (id === requestId.current) setThinking(false);
    },
    [ragApi, source, reset],
  );

  const handleClose = () => {
    reset();
    onClose();
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey && e.key === 'Enter') ask(question);
  };

  const askPinned = (pin: PinnedQuestion) => {
    setQuestion(pin.question);
    ask(pin.question, pin);
  };

  return (
    <Dialog open={open} onClose={handleClose} fullWidth maxWidth="lg">
      <DialogTitle>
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
            {pinned.map(pin => (
              <Chip
                key={pin.question}
                label={pin.question}
                clickable
                color={activePin === pin ? 'primary' : 'default'}
                variant={activePin === pin ? 'default' : 'outlined'}
                onClick={() => askPinned(pin)}
              />
            ))}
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
            <Link to={activePin.link.url} className={classes.pinnedLink}>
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
        {answer && (
          <Box py={3}>
            <Typography variant="h6">Response</Typography>
            <MarkdownContent content={answer} linkTarget="_blank" />
          </Box>
        )}
        {entityRefs.length > 0 && (
          <Box py={1}>
            <Typography variant="h6">Related Entities</Typography>
            <List dense>
              {entityRefs.map(ref => (
                <ListItem key={ref}>
                  <EntityRefLink entityRef={ref} defaultKind="Component" />
                </ListItem>
              ))}
            </List>
          </Box>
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
      if (e.ctrlKey && e.key === ',') {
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
