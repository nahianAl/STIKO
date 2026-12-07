/**
 * The words on /pricing. Kept apart from the page so the copy can be read and
 * changed without wading through JSX.
 *
 * Accuracy rule: the ONLY things that differ between plans are the three limits
 * in lib/plans.ts (projects, packages per project, and storage). Every review feature is on every
 * plan — nothing in the product checks the plan for anything else. If a
 * feature is ever gated, the comparison table below must say so.
 */
import { PLANS } from '@/lib/plans';
import { formatBytes } from '@/lib/design';
import { TRASH_RETENTION_DAYS } from '@/lib/trash';

const free = PLANS.free;
const standard = PLANS.standard;

export const projectsLabel = (max: number | null) =>
  max === null ? 'Unlimited projects' : `${max} projects`;

export const packagesLabel = (max: number | null) =>
  max === null ? 'Unlimited packages per project' : `${max} packages per project`;

export const STANDARD_STORAGE = formatBytes(standard.storageBytes);

/** A word the page explains with a "?" tooltip. */
export type Term = 'project' | 'package' | 'submission';

/**
 * What each Term means. Wording supplied by the stiko team (2026-12-06): a
 * project groups packages, a package groups submissions, a submission is one
 * numbered set of files with its own comments and approval.
 */
export const GLOSSARY: Record<Term, { title: string; body: string }> = {
  project: {
    title: 'Project',
    body: 'A job or client engagement. It contains the packages and all the file submissions under each package for that work.',
  },
  package: {
    title: 'Package',
    body: 'A folder which could be treated as a domain of a project specific to a team. It contains all sets of submission files uploaded for sharing and getting feedback.',
  },
  submission: {
    title: 'Submission',
    body: 'A set of files can be submitted under a package. Each time you submit new files under the same package, it records as a new submission with its own comments and approval. All submissions are numbered and tracked in order.',
  },
};

export interface PlanLimit {
  text: string;
  term?: Term;
}

export interface PlanCopy {
  tagline: string;
  /** The limits, which are what actually differ. */
  limits: PlanLimit[];
  /** What both plans share, said once per card. */
  shared: string[];
}

const SHARED = ['Unlimited reviewers and collaborators', 'Every review tool, nothing held back'];

export const FREE_COPY: PlanCopy = {
  tagline: 'For trying stiko on a real project.',
  limits: [
    { text: projectsLabel(free.maxProjects), term: 'project' },
    { text: packagesLabel(free.maxPackagesPerProject), term: 'package' },
    { text: `${formatBytes(free.storageBytes)} of storage` },
  ],
  shared: SHARED,
};

export const STANDARD_COPY: PlanCopy = {
  tagline: 'For teams with reviews on the go every week.',
  limits: [
    { text: projectsLabel(standard.maxProjects), term: 'project' },
    { text: packagesLabel(standard.maxPackagesPerProject), term: 'package' },
    { text: `${formatBytes(standard.storageBytes)} of storage` },
  ],
  shared: [...SHARED, 'Invoices, card changes and cancelling, self-serve'],
};

/** A comparison row: a label, and what each plan gets. `true` renders a check. */
export interface CompareRow {
  label: string;
  /** Adds a "?" tooltip explaining this word. */
  term?: Term;
  detail?: string;
  free: string | true;
  standard: string | true;
}

export const LIMIT_ROWS: CompareRow[] = [
  { label: 'Projects', term: 'project', free: String(free.maxProjects), standard: 'Unlimited' },
  {
    label: 'Packages per project',
    term: 'package',
    // Trashed packages are not counted (projectPackageUsage counts live ones),
    // so deleting one frees its slot at once — unlike storage, below.
    detail: 'Deleting a package frees up its slot straight away.',
    free: String(free.maxPackagesPerProject),
    standard: 'Unlimited',
  },
  {
    label: 'Storage',
    detail: `Files and comment attachments. Deleted packages and projects keep counting for ${TRASH_RETENTION_DAYS} days, while they can still be restored.`,
    free: formatBytes(free.storageBytes),
    standard: formatBytes(standard.storageBytes),
  },
  { label: 'Reviewers and collaborators', free: 'Unlimited', standard: 'Unlimited' },
];

/** Every feature is on both plans, so each row is a check in both columns. */
const both = (label: string, detail: string, term?: Term): CompareRow => ({
  label,
  detail,
  term,
  free: true,
  standard: true,
});

/** The feature half of the comparison, in titled groups. Wording supplied by the stiko team (2026-12-06). */
export const FEATURE_GROUPS: { title: string; rows: CompareRow[] }[] = [
  {
    title: 'Files',
    rows: [
      both(
        '3D CAD Models',
        'STEP, STL, SLDPRT, FBX, OBJ, IGES, GLB, 3DM and more — with section planes and part colours.'
      ),
      both('Documents and Drawings', 'PDF, DWG and DXF.'),
      both('Images and Video', 'PNG, JPEG and MP4.'),
    ],
  },
  {
    title: 'Review tools',
    rows: [
      both(
        'Pinned Comments and Tag Mentions',
        'Pinpoint a part on any file and make a comment. Tag your team if you want. It shows up on the comment panel. Clicking on the comment takes you back to the exact point on the file.'
      ),
      both('Markup and Highlight', 'Pens, shapes, arrows, highlighting and text boxes to demonstrate feedback.'),
      both(
        'Measure and Calibrate',
        'Measure linear length, angle, and calibrate dimensions of files where necessary. Convert to appropriate units.'
      ),
      both(
        'Insert Image for Reference',
        'Insert an image over any file for reference. You can use markup tools for explanation.'
      ),
      both(
        'Comment Panel',
        'All pinned comments, markups and image attachments over a file show up here. You can write general comments here too. You can also attach any file as a reviewer in the panel.'
      ),
      both('AI Summary', 'AI provides a summary of the comments and feedback to show you the status of the project.'),
    ],
  },
  {
    title: 'Version control',
    rows: [
      both(
        'Submissions and History',
        'Every round kept in order under the submissions panel. The name of each submission set can be changed but the time stamp would remain.',
        'submission'
      ),
      both(
        'Invite per Submission',
        'You can invite recipients as a viewer, commenter, or uploader per submission or for all submissions within the package. A viewer can only look at the files, a commenter can view the files and use all review tools, while an uploader can do everything including submitting files of their own.'
      ),
      both(
        'Control Downloads',
        'You can control whether a recipient can download the files or not. This could be the viewer, commenter or even the uploader.'
      ),
    ],
  },
];

export interface FaqItem {
  q: string;
  a: string;
}

/** Plans and billing: only on this page. */
export const FAQ: FaqItem[] = [
  {
    q: 'Do reviewers and collaborators need to pay?',
    a: 'No. Invite as many people as you like on either plan. Only the project owner needs a plan, and storage and projects count against the owner.',
  },
  {
    q: 'What counts toward storage?',
    a: `The files you upload and the attachments people add to comments. Deleting a file frees its space straight away. Deleted packages and projects go to the trash, where you can restore them for ${TRASH_RETENTION_DAYS} days — they keep counting until they're removed for good.`,
  },
  {
    q: 'What happens if I go over a Free limit?',
    a: "Nothing is deleted. Everyone can still view, comment and download. You just can't add projects or packages, or upload, until you're back under the limit or upgrade.",
  },
  {
    q: 'Can I switch between monthly and yearly, or cancel?',
    a: 'Yes, any time, from Plan & billing. Switching is prorated. If you cancel, you keep Standard until the end of the period you paid for.',
  },
  {
    q: 'How do payments work?',
    a: 'Payments are handled securely by Stripe. You can update your card and download every invoice from Plan & billing.',
  },
];

/**
 * The marketing site's FAQ (www.stiko.design, home page), copied word for word
 * on 2026-12-06 so the two say the same thing. KEEP IN STEP with Webflow when
 * either changes. The only edit is a closing full stop on each answer, which
 * the site leaves off and every other answer on this page has.
 */
export const SITE_FAQ: FaqItem[] = [
  {
    q: 'How do you conduct a project in stiko?',
    a: 'You open a project. You can add multiple packages under it, which represent different aspects of the project. In each package, you can make as many submissions of files as you want. Each submission is tracked. Reviewers can comment on each file type within any submission.',
  },
  {
    q: 'Can I upload all file types together in a single upload?',
    a: 'Yes, you can upload 2D drawings, 3D CAD models, PDFs, images and videos all at once under a package in each project.',
  },
  {
    q: 'Is there a maximum file size limit?',
    a: 'You can upload as many files as you want. However, the maximum file size depends on your plan.',
  },
  {
    q: 'Can I share files with anyone?',
    a: 'Yes, you can invite people by email or send a share link. They land straight on the files in their browser.',
  },
  {
    q: 'What capabilities does a recipient have when project files are shared with them?',
    a: 'It depends on the role you give them. A viewer can look at the files, a commenter can add markups and comments and an uploader can submit files of their own. Downloading is granted per person.',
  },
  {
    q: 'What is the benefit of submitting project files in stiko instead of email?',
    a: 'Email scatters a review across attachments and threads. In stiko, the files, the markups and the submission history live in one place, so nobody has to work out which file is being discussed at any stage of a project.',
  },
  {
    q: 'What does version control look like in stiko?',
    a: 'When multiple files are uploaded at once, they are grouped under a specific submission, for example, Submission 1. All comments, annotations and feedback provided by reviewers are tied to this submission. Once the original designer receives the feedback and makes updates, such as revising a CAD file or updating a PDF or image, they can upload the new set of files as Submission 2. Any feedback given on those updated files will be recorded under Submission 2. The process goes on.',
  },
  {
    q: 'How does markup and commenting work in stiko?',
    a: 'stiko includes built-in markup and commenting tools that let users leave visual annotations, comments and feedback directly on files. Whether it’s a CAD file, a PDF, an image or a video, reviewers can illustrate their points clearly in the context of the file, helping reduce ambiguity and revision cycles.',
  },
  {
    q: 'How secure is file sharing in stiko?',
    a: 'Access is decided per person and per package: their role, whether they can download and which submissions they’re allowed to see. Data is encrypted in transit and at rest to ensure your work remains secure.',
  },
  {
    q: 'Does stiko keep track of who made changes or left feedback?',
    a: 'Yes. Every submission, file and comment carries who added it and when, so the record is already there when you need it for an audit or a handoff.',
  },
  {
    q: 'Do recipients need an account to access shared files?',
    a: 'Viewers don’t. A share link opens the package straight away. People who need to comment or upload sign in once from their invite, so their contributions are attributable.',
  },
];
