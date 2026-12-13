import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { TRANSPORT_CHOICES } from './rows';
import { buildTemplate, readTemplate } from './template';

describe('Excel template', () => {
  it('round-trips: download, fill in, upload', async () => {
    const blob = await buildTemplate();
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(await blob.arrayBuffer());
    const ws = wb.getWorksheet('Trips')!;

    // The transport column offers the dropdown.
    const validation = ws.getCell('C2').dataValidation;
    expect(validation.type).toBe('list');
    expect(validation.formulae?.[0]).toContain(TRANSPORT_CHOICES.airplane);

    ws.getRow(2).values = ['Hà Nội', 'Huế', TRANSPORT_CHOICES.train, '10/2025', '07:00', '20:30'];
    ws.getRow(3).values = ['Huế', 'Đà Nẵng', TRANSPORT_CHOICES.motorcycle];
    // Excel turning typed values into real dates/times must still work.
    ws.getRow(4).values = ['Đà Nẵng', 'Hội An', 'Xe đạp', new Date(Date.UTC(2025, 10, 1)), 0.375];

    const filled = await wb.xlsx.writeBuffer();
    const trips = await readTemplate(new File([filled], 'trips.xlsx'));
    expect(trips).toHaveLength(3);
    expect(trips[0]).toMatchObject({ row: 2, from: 'Hà Nội', to: 'Huế', transport: 'train', date: '2025-10', depart: '07:00', arrive: '20:30' });
    expect(trips[1]).toMatchObject({ transport: 'motorcycle', date: null, depart: null });
    expect(trips[2]).toMatchObject({ transport: 'bicycle', date: '2025-11', depart: '09:00' });
    expect(trips.every((t) => t.errors.length === 0)).toBe(true);
  });

  it('follows renamed or reordered columns', async () => {
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Sheet1');
    ws.addRow(['Phương tiện', 'Điểm đến', 'Điểm đi']);
    ws.addRow(['Máy bay', 'Bangkok', 'Hà Nội']);
    const trips = await readTemplate(new File([await wb.xlsx.writeBuffer()], 'x.xlsx'));
    expect(trips).toEqual([expect.objectContaining({ from: 'Hà Nội', to: 'Bangkok', transport: 'airplane' })]);
  });

  it('rejects files that are not workbooks', async () => {
    await expect(readTemplate(new File(['hello'], 'x.xlsx'))).rejects.toThrow(/not an Excel workbook/);
  });
});
