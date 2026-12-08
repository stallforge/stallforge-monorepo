import { useT } from '../../shell/use-t.ts';
import type { StepKey, StepState } from './model.ts';

type Props = {
  name: string;
  steps: readonly { key: StepKey; state: StepState }[];
  liveMessage: string;
};

const LABEL_KEY: Record<StepKey, string> = {
  download: 'plugins.downloading_name',
  check: 'ui.pluginsReview.progress.check',
  enable: 'ui.pluginsReview.progress.enable',
};

export function ProgressSteps({ name, steps, liveMessage }: Props) {
  const t = useT();
  return (
    <div>
      <ol aria-label={t('plugins.downloading_name', { name })}>
        {steps.map((step) => (
          <li key={step.key} data-state={step.state}>
            {t(LABEL_KEY[step.key], { name })}
          </li>
        ))}
      </ol>
      <div aria-live="polite" aria-atomic="true" className="ds-sr-only">
        {liveMessage}
      </div>
    </div>
  );
}
