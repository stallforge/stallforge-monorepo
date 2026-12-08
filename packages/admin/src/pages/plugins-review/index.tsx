import type { PageProps } from '../../shell/routes.ts';
import { ReviewView } from './review-view.tsx';

export default function PluginsReviewPage(props: PageProps) {
  return <ReviewView {...props} />;
}
