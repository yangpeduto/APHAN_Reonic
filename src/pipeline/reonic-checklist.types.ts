/**
 * Mirror of Reonic's official `checklist.types.ts` contract so both `src/pipeline/` (browser-safe)
 * and `server/` typecheck strictly without importing from gitignored `data/reonic-challenge/`.
 */

export type ChecklistParentType =
  | 'h360Request'
  | 'h360Offer'
  | 'h360Installation'
  | 'b360Request'
  | 'b360Offer'
  | 'b360Installation'
  | 'electricalRequest'
  | 'electricalOffer'
  | 'electricalInstallation';

export type AllowedAttachmentType = 'Image' | 'Pdf' | 'Video' | 'Both' | 'All';

export type ConditionalAction = {
  action: 'show' | 'hide';
  condition: {
    type: 'partFilled';
    filled: boolean;
    itemId: string;
    partId: string;
  };
};

export type CheckboxPart = {
  id: string;
  text: string;
  required: boolean;
};

export type RadioPart = {
  id: string;
  text: string;
};

export type ImagePart = {
  id: string;
  title: string;
  description: string;
  required: boolean;
  maxAttachments: number;
  allowedAttachmentType: AllowedAttachmentType;
};

export type OfficialChecklistItem =
  | {
      id: string;
      type: 'Checkbox';
      title: string;
      description: string;
      conditionalAction?: ConditionalAction;
      parts: CheckboxPart[];
    }
  | {
      id: string;
      type: 'Radio';
      title: string;
      description: string;
      required: boolean;
      isDropdown: boolean;
      conditionalAction?: ConditionalAction;
      parts: RadioPart[];
    }
  | {
      id: string;
      type: 'Image';
      title: string;
      description: string;
      conditionalAction?: ConditionalAction;
      parts: ImagePart[];
    }
  | {
      id: string;
      type: 'Freetext';
      title: string;
      description: string;
      required: boolean;
      rows: number;
      isSingleLine: boolean;
      conditionalAction?: ConditionalAction;
    }
  | {
      id: string;
      type: 'Signature';
      title: string;
      description: string;
      required: boolean;
      locksSegment: boolean;
      signingPersonType: 'User' | 'Customer' | 'Other';
      conditionalAction?: ConditionalAction;
    }
  | {
      id: string;
      type:
        'Title' | 'Description' | 'PlannedLayout' | 'Datasheets' | 'ComponentList' | 'CircuitPlan';
      title: string;
      description?: string;
      conditionalAction?: ConditionalAction;
    };

export type OfficialChecklistSegment = {
  name: string;
  textColor: string;
  backgroundColor: string;
  conditionalAction?: ConditionalAction;
  items: OfficialChecklistItem[];
};

export type OfficialChecklistBlock = {
  name: string;
  textColor: string;
  backgroundColor: string;
  conditionalAction?: ConditionalAction;
  segments: OfficialChecklistSegment[];
};

export type OfficialChecklist = {
  name?: string;
  type: ChecklistParentType;
  blocks: OfficialChecklistBlock[];
};
