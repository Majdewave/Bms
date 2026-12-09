export type StructuredFieldKind = 'text' | 'textarea' | 'date' | 'number'

export type StructuredReportField = {
  id: string
  label: string
  kind: StructuredFieldKind
  unitId?: string
  unitLabel?: string
}

export type StructuredReportTableColumn = {
  id: string
  label: string
  kind: Exclude<StructuredFieldKind, 'date' | 'textarea'>
}

export type StructuredReportTableRow = {
  id: string
  label: string
  editableLabel?: boolean
  kind?: Exclude<StructuredFieldKind, 'date' | 'textarea'>
  unitId?: string
  unitLabel?: string
}

export type StructuredReportSection = {
  id: string
  title: string
  fields?: StructuredReportField[]
  table?: {
    id: string
    rowLabel: string
    columns: StructuredReportTableColumn[]
    rows: StructuredReportTableRow[]
    allowAddingRows?: boolean
  }
}

export type StructuredReportTemplate = {
  id: string
  version: number
  name: string
  sections: StructuredReportSection[]
}

export const structuredInterpretationTemplates: StructuredReportTemplate[] = [
  {
    id: 'clienta.echo-doppler',
    version: 2,
    name: 'אקו דופלר',
    sections: [
      {
        id: 'exam-details',
        title: 'פרטי הבדיקה',
        fields: [
          { id: 'exam-date', label: 'תאריך הבדיקה', kind: 'date' },
          { id: 'interpreter-details', label: 'פרטי המפענח', kind: 'text' },
          { id: 'response', label: 'תשובה', kind: 'text' },
          { id: 'intake-number', label: 'מס׳ קלט', kind: 'text' },
          { id: 'reason', label: 'סיבת הבדיקה', kind: 'textarea' },
          { id: 'rhythm', label: 'מקצב', kind: 'text' },
          { id: 'heart-rate', label: 'קצב לב', kind: 'number' },
          { id: 'imaging-quality', label: 'איכות ההדמיה', kind: 'text' },
          { id: 'height', label: 'גובה', kind: 'number' },
          { id: 'height-measurement-date', label: 'תאריך מדידת גובה', kind: 'date' },
          { id: 'weight', label: 'משקל', kind: 'number' },
          { id: 'weight-measurement-date', label: 'תאריך מדידת משקל', kind: 'date' },
          { id: 'body-surface-area', label: 'שטח גוף', kind: 'number' },
        ],
      },
      {
        id: 'aorta',
        title: 'אאורטה ופתיחת המסתם האאורטלי',
        table: {
          id: 'aorta-measurements',
          rowLabel: 'מדידה',
          columns: [{ id: 'value', label: 'ערך', kind: 'number' }],
          rows: [
            { id: 'ascending-aorta', label: 'אאורטה עולה', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'aortic-sinuses', label: 'סינוסים אאורטליים', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'aortic-root', label: 'שורש האאורטה', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'aortic-valve-opening', label: 'פתיחת המסתם האאורטלי', unitId: 'mm', unitLabel: 'מ״מ' },
          ],
        },
      },
      {
        id: 'left-atrium-ventricles',
        title: 'פרוזדור שמאלי וחדרים',
        table: {
          id: 'chamber-measurements',
          rowLabel: 'מדידה',
          columns: [{ id: 'value', label: 'ערך', kind: 'number' }],
          rows: [
            { id: 'left-atrium-ant-post', label: 'פרוזדור שמאלי (Ant-Post)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'left-atrium-sup-inf', label: 'פרוזדור שמאלי (Sup-Inf)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'left-atrium-area-vc4', label: 'שטח פרוזדור שמאלי (V-C-4)', unitId: 'cm2', unitLabel: 'סמ״ר' },
            { id: 'left-atrium-volume', label: 'נפח עלייה', unitId: 'cm3', unitLabel: 'סמ״ק' },
            { id: 'right-ventricle', label: 'חדר ימני', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'lv-width-diastole', label: 'רוחב חדר שמאלי בזמן דיאסטולה', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'lv-width-systole', label: 'רוחב חדר שמאלי בזמן סיסטולה', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'interventricular-septum', label: 'עובי המחיצה הבין־חדרית', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'interventricular-septum-base', label: 'עובי המחיצה הבין־חדרית (בבסיס הלב)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'interventricular-septum-middle', label: 'עובי המחיצה הבין־חדרית (באמצע)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'interventricular-septum-apex', label: 'עובי המחיצה הבין־חדרית (בחוד הלב)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall', label: 'עובי דופן אחורית', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall-base', label: 'עובי דופן אחורית (בבסיס הלב)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall-middle', label: 'עובי דופן אחורית (באמצע)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall-apex', label: 'עובי דופן אחורית (בחוד הלב)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall-motion-middle', label: 'תנועתיות הדופן האחורית (באמצע)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'posterior-wall-motion-apex', label: 'תנועתיות הדופן האחורית (בחוד הלב)', unitId: 'mm', unitLabel: 'מ״מ' },
          ],
        },
        fields: [
          { id: 'regional-wall-motion', label: 'תנועתיות לפי מיקומים נוספים', kind: 'textarea' },
        ],
      },
      {
        id: 'valves',
        title: 'מסתמים',
        table: {
          id: 'valve-measurements',
          rowLabel: 'מדידה',
          columns: [{ id: 'value', label: 'ערך', kind: 'number' }],
          rows: [
            { id: 'lvot', label: 'קוטר (LVOT)', unitId: 'mm', unitLabel: 'מ״מ' },
            { id: 'mitral-area-2d', label: 'שטח המסתם המיטרלי (D-2)', unitId: 'cm2', unitLabel: 'סמ״ר' },
            { id: 'mitral-area-doppler', label: 'שטח המסתם המיטרלי לפי דופלר', unitId: 'cm2', unitLabel: 'סמ״ר' },
            { id: 'aortic-area-doppler', label: 'שטח המסתם האאורטלי לפי דופלר', unitId: 'cm2', unitLabel: 'סמ״ר' },
            { id: 'max-flow-velocity', label: 'מהירות זרימה מקסימלית', unitId: 'm-per-sec', unitLabel: 'm/sec' },
            { id: 'mean-flow-velocity', label: 'מהירות זרימה ממוצעת', unitId: 'm-per-sec', unitLabel: 'm/sec' },
            { id: 'max-pressure-gradient', label: 'מפל לחצים מקסימלי' },
            { id: 'mean-pressure-gradient', label: 'מפל לחצים ממוצע' },
            { id: 'pulmonary-valve', label: 'מסתם פולמונרי', kind: 'text' },
            { id: 'tricuspid-valve', label: 'מסתם טריקוספידלי', kind: 'text' },
            { id: 'estimated-pulmonary-pressure', label: 'לחץ ריאתי מוערך' },
          ],
        },
      },
      {
        id: 'summary',
        title: 'סיכום',
        fields: [
          { id: 'estimated-ef', label: 'Estimated EF', kind: 'number', unitId: 'percent', unitLabel: '%' },
          { id: 'echo-report-type', label: 'בדיקת אקו-דופלר', kind: 'text' },
          { id: 'findings', label: 'ממצאים', kind: 'textarea' },
          { id: 'echo-diagnoses', label: 'אבחנות אקוקרדיוגרפיות', kind: 'textarea' },
        ],
      },
    ],
  },
  {
    id: 'clienta.stress-echo',
    version: 3,
    name: 'אקו במאמץ',
    sections: [
      {
        id: 'exam-details',
        title: 'פרטי הבדיקה',
        fields: [
          { id: 'exam-date', label: 'תאריך הבדיקה', kind: 'date' },
          { id: 'interpreter-details', label: 'פרטי המפענח', kind: 'text' },
          { id: 'height', label: 'גובה', kind: 'number' },
          { id: 'weight', label: 'משקל', kind: 'number' },
          { id: 'body-surface-area', label: 'שטח גוף', kind: 'number' },
          { id: 'referral-reason', label: 'סיבת ההפניה', kind: 'textarea' },
          { id: 'medications', label: 'תרופות', kind: 'textarea' },
          { id: 'resting-echo-findings', label: 'ממצאים עיקריים באקו מנוחה', kind: 'textarea' },
        ],
      },
      {
        id: 'test-course',
        title: 'מהלך הבדיקה',
        fields: [
          { id: 'rest-heart-rate', label: 'דופק במנוחה', kind: 'number' },
          { id: 'rest-blood-pressure', label: 'לחץ דם במנוחה', kind: 'text', unitId: 'mmhg', unitLabel: 'mmHg' },
          { id: 'peak-heart-rate', label: 'דופק בשיא מאמץ', kind: 'number' },
          { id: 'peak-blood-pressure', label: 'לחץ דם בשיא מאמץ', kind: 'text', unitId: 'mmhg', unitLabel: 'mmHg' },
          { id: 'rest-target-heart-rate-percent', label: 'דופק (% מדופק מטרה) במנוחה', kind: 'number', unitId: 'percent', unitLabel: '%' },
          { id: 'peak-target-heart-rate-percent', label: 'דופק (% מדופק מטרה) בשיא מאמץ', kind: 'number', unitId: 'percent', unitLabel: '%' },
          { id: 'protocol', label: 'פרוטוקול', kind: 'text' },
          { id: 'duration', label: 'מאמץ הופסק לאחר — דקות', kind: 'number', unitId: 'minutes', unitLabel: 'דקות' },
          { id: 'duration-seconds', label: 'מאמץ הופסק לאחר — שניות', kind: 'number', unitId: 'seconds', unitLabel: 'שניות' },
          { id: 'mets', label: 'METS', kind: 'number', unitId: 'mets', unitLabel: 'METS' },
          { id: 'stopping-reason', label: 'סיבת הפסקת המאמץ', kind: 'textarea' },
        ],
      },
      {
        id: 'response',
        title: 'תוצאות הבדיקה',
        fields: [
          { id: 'clinical-response', label: 'תגובה קלינית', kind: 'text' },
          { id: 'response-details', label: 'פירוט', kind: 'textarea' },
          { id: 'ecg-changes', label: 'שינויי אק״ג', kind: 'textarea' },
          { id: 'rwma-rest', label: 'RWMA במנוחה', kind: 'textarea' },
          { id: 'rwma-peak', label: 'RWMA בשיא מאמץ', kind: 'textarea' },
          { id: 'stress-echo-examination', label: 'בדיקת אקו במאמץ', kind: 'text' },
        ],
      },
      {
        id: 'hemodynamics',
        title: 'המודינמיקה',
        table: {
          id: 'hemodynamic-measurements',
          rowLabel: 'שם בדיקה',
          columns: [
            { id: 'rest', label: 'מנוחה', kind: 'number' },
            { id: 'peak', label: 'שיא מאמץ', kind: 'number' },
          ],
          rows: [
            { id: 'tricuspid-systolic-gradient', label: 'מפל סיסטולי על ה־Tricuspid', kind: 'number' },
            { id: 'mitral-gradient', label: 'מפל מיטרלי ממ״כ (שיא/ממוצע)', kind: 'text', unitId: 'mmhg' },
            { id: 'mr-severity', label: 'חומרת MR', kind: 'text' },
            { id: 'aortic-gradient', label: 'מפל אאורטלי ממ״כ (שיא/ממוצע)', kind: 'text', unitId: 'mmhg' },
            { id: 'lvot-gradient', label: 'מפל באפיק המוצא של חדר שמאל', kind: 'number' },
          ],
        },
      },
      {
        id: 'summary',
        title: 'סיכום והערות',
        fields: [
          { id: 'summary', label: 'סיכום', kind: 'textarea' },
          { id: 'operator-comments', label: 'הערות מבצע הבדיקה', kind: 'textarea' },
          { id: 'diagnosis', label: 'אבחנה', kind: 'textarea' },
          { id: 'technician', label: 'טכנאי מבצע', kind: 'text' },
          { id: 'physician-notes', label: 'הערות רופא', kind: 'textarea' },
        ],
      },
    ],
  },
]

export function tableCellValueId(sectionId: string, tableId: string, rowId: string, columnId: string) {
  return `table:${sectionId}:${tableId}:${rowId}:${columnId}`
}
