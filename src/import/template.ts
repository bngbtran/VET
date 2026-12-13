import { TRANSPORT_MODES } from '../models/transport';
import { AppError } from '../utils/errors';
import { fold, parseRows, TRANSPORT_CHOICES, type RawRow, type TripRow } from './rows';

/**
 * The Excel side of trip import. ExcelJS is large, so it is only loaded when someone actually
 * downloads a template or uploads a sheet.
 */
const loadExcel = () => import('exceljs').then((m) => m.default ?? m);

const SHEET = 'Trips';
/** Rows that get the transport dropdown and text formatting. More can be added by copying a row. */
const PREPARED_ROWS = 1000;

const COLUMNS = [
  { key: 'from', header: 'Điểm đi (From)', width: 30 },
  { key: 'to', header: 'Điểm đến (To)', width: 30 },
  { key: 'transport', header: 'Phương tiện (Transport)', width: 24 },
  { key: 'date', header: 'Tháng (Month MM/YYYY)', width: 22 },
  { key: 'depart', header: 'Giờ đi (Depart HH:MM)', width: 20 },
  { key: 'arrive', header: 'Giờ đến (Arrive HH:MM)', width: 21 },
] as const;

type ColumnKey = (typeof COLUMNS)[number]['key'];

/** Header keywords, folded, for reading sheets whose columns were renamed or reordered. */
const HEADER_WORDS: Record<ColumnKey, string[]> = {
  from: ['diem di', 'from', 'origin', 'noi di', 'xuat phat'],
  to: ['diem den', 'to', 'destination', 'noi den'],
  transport: ['phuong tien', 'transport', 'mode', 'vehicle'],
  date: ['thang', 'month', 'ngay', 'date'],
  depart: ['gio di', 'depart', 'start', 'khoi hanh'],
  arrive: ['gio den', 'arrive', 'end', 'arrival'],
};

const EXAMPLES = [
  ['Hà Nội', 'Ninh Bình', TRANSPORT_CHOICES.car, '10/2025', '07:30', '09:30'],
  ['Ninh Bình', 'Huế', TRANSPORT_CHOICES.train, '10/2025', '13:00', ''],
  ['Huế', 'Đà Nẵng', TRANSPORT_CHOICES.motorcycle, '10/2025', '', ''],
  ['Đà Nẵng', 'TP. Hồ Chí Minh', TRANSPORT_CHOICES.airplane, '11/2025', '18:00', '19:20'],
];

export async function buildTemplate(): Promise<Blob> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  wb.creator = 'Vệt';

  const ws = wb.addWorksheet(SHEET, { views: [{ state: 'frozen', ySplit: 1 }] });
  ws.columns = COLUMNS.map((c) => ({ header: c.header, key: c.key, width: c.width }));
  const header = ws.getRow(1);
  header.font = { bold: true, color: { argb: 'FF1A1A1A' } };
  header.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF2B45A' } };
  header.alignment = { vertical: 'middle' };
  header.height = 22;

  const choices = `"${TRANSPORT_MODES.map((m) => TRANSPORT_CHOICES[m]).join(',')}"`;
  for (let r = 2; r <= PREPARED_ROWS + 1; r++) {
    const row = ws.getRow(r);
    // Text format keeps "10/2025" and "08:30" exactly as typed instead of turning them into dates.
    for (let c = 1; c <= COLUMNS.length; c++) row.getCell(c).numFmt = '@';
    row.getCell(3).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: [choices],
      showErrorMessage: true,
      errorStyle: 'stop',
      errorTitle: 'Phương tiện',
      error: 'Chọn phương tiện trong danh sách / Pick a transport from the list.',
    };
  }

  const help = wb.addWorksheet('Hướng dẫn (Help)');
  help.columns = [{ width: 28 }, { width: 28 }, { width: 24 }, { width: 22 }, { width: 20 }, { width: 21 }];
  const lines: (string | string[])[] = [
    'Cách điền / How to fill in',
    '',
    `• Mỗi dòng trong sheet "${SHEET}" là một chuyến đi. Không giới hạn số dòng. / One row per trip, as many as you like.`,
    '• Điểm đi, Điểm đến: tên địa điểm (“Đà Nẵng”, “Hội An, Quảng Nam”) hoặc toạ độ “16.054, 108.202”.',
    '• Phương tiện: chọn từ danh sách thả xuống. Để trống = Ô tô. / Pick from the dropdown; empty = car.',
    '• Tháng (MM/YYYY), Giờ đi và Giờ đến (HH:MM) không bắt buộc. / Month and times are optional.',
    '• Nên để điểm đi của dòng sau trùng điểm đến của dòng trước; nếu không, Vệt sẽ tự thêm chặng nối.',
    '  If a trip does not start where the previous one ended, a connecting leg is added.',
    '',
    'Ví dụ / Example:',
    COLUMNS.map((c) => c.header),
    ...EXAMPLES,
  ];
  lines.forEach((line, i) => {
    const row = help.getRow(i + 1);
    if (Array.isArray(line)) line.forEach((v, c) => (row.getCell(c + 1).value = v));
    else row.getCell(1).value = line;
  });
  help.getRow(1).font = { bold: true, size: 14 };
  help.getRow(lines.findIndex(Array.isArray) + 1).font = { bold: true };

  const buffer = await wb.xlsx.writeBuffer();
  return new Blob([buffer], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

export async function readTemplate(file: File): Promise<TripRow[]> {
  const ExcelJS = await loadExcel();
  const wb = new ExcelJS.Workbook();
  try {
    await wb.xlsx.load(await file.arrayBuffer());
  } catch (err) {
    throw new AppError('invalid-project', 'That file is not an Excel workbook (.xlsx). Download the template and fill it in.', String(err));
  }
  const ws = wb.getWorksheet(SHEET) ?? wb.worksheets.find((w) => w.state !== 'hidden' && w.rowCount > 0) ?? wb.worksheets[0];
  if (!ws) throw new AppError('invalid-project', 'The workbook has no sheets.');

  // Find the header row (normally row 1) and which column holds what.
  let headerRow = 0;
  let columns: Record<ColumnKey, number> = { from: 1, to: 2, transport: 3, date: 4, depart: 5, arrive: 6 };
  for (let r = 1; r <= Math.min(5, ws.rowCount); r++) {
    const found = matchHeaders(ws.getRow(r).values as unknown[]);
    if (found) {
      headerRow = r;
      columns = found;
      break;
    }
  }

  const raw: RawRow[] = [];
  ws.eachRow({ includeEmpty: false }, (row, number) => {
    if (number <= headerRow) return;
    raw.push({
      row: number,
      cells: COLUMNS.map((c) => (columns[c.key] > 0 ? row.getCell(columns[c.key]).value : null)),
    });
  });
  return parseRows(raw);
}

/** Column numbers by header text, or null when this row doesn't look like the header. */
function matchHeaders(values: unknown[]): Record<ColumnKey, number> | null {
  // ExcelJS row values are sparse and 1-based; Array.from fills the holes.
  const texts = Array.from(values, (v) => (typeof v === 'string' ? fold(v) : ''));
  const result = {} as Record<ColumnKey, number>;
  const taken = new Set<number>();
  for (const { key } of COLUMNS) {
    const index = texts.findIndex(
      (t, i) => !taken.has(i) && HEADER_WORDS[key].some((w) => t === w || t.startsWith(`${w} `) || t.includes(`(${w}`)),
    );
    result[key] = index;
    if (index > 0) taken.add(index);
  }
  return result.from > 0 && result.to > 0 ? result : null;
}
