import type { PageProps } from '../../shell/routes.ts';
import { ReviewView } from '../plugins-review/review-view.tsx';

export default function PluginsReviewUploadPage(props: PageProps) {
  return <ReviewView {...props} mode="upload" />;
}
