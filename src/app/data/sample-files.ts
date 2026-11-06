/**
 * Demo-mode sample documents, drawn as small receipt images so they can be
 * previewed and downloaded like real uploads. Names follow what phones and
 * scanners produce, and most carry enough for filing by name to work.
 */
export async function sampleFiles(): Promise<File[]> {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(Math.max(1, now.getMonth())).padStart(2, '0');
  const d = (day: number) => `${y}-${m}-${String(day).padStart(2, '0')}`;
  const specs: [string, string[]][] = [
    [`${d(22)} Harbor Grill 64.18.png`, ['HARBOR GRILL', d(22), 'Lunch, 2 guests', 'TOTAL $64.18']],
    [
      `Scan_Amazon_${d(24)}_48.50.png`,
      ['AMAZON.COM', d(24), 'Desk organizer, printer paper', 'TOTAL $48.50'],
    ],
    [
      `Invoice Brightway INV-2731 ${d(21)} 3850.00.png`,
      [
        'INVOICE INV-2731',
        'Brightway Logistics',
        d(21),
        'Leadership workshop',
        'AMOUNT DUE $3,850.00',
      ],
    ],
    [`W9 Coastal Video.png`, ['FORM W-9', 'Coastal Video LLC', 'TIN on file']],
    [
      `First Coast Bank statement ${d(28)}.png`,
      ['FIRST COAST BANK', 'Business Checking ••4821', `Statement ending ${d(28)}`],
    ],
    [`photo (3).png`, ['(blurry)', '', 'TOTAL $??.??']],
  ];
  return Promise.all(specs.map(([name, lines]) => drawReceipt(name, lines, now.getTime())));
}

function drawReceipt(name: string, lines: string[], lastModified: number): Promise<File> {
  const c = document.createElement('canvas');
  c.width = 360;
  c.height = 120 + lines.length * 34;
  const g = c.getContext('2d')!;
  g.fillStyle = '#fbfaf6';
  g.fillRect(0, 0, c.width, c.height);
  g.strokeStyle = '#c9c4b5';
  g.setLineDash([6, 5]);
  g.strokeRect(10, 10, c.width - 20, c.height - 20);
  g.fillStyle = '#1d2a27';
  g.font = '600 20px ui-monospace, Menlo, monospace';
  g.fillText(lines[0], 32, 60);
  g.font = '16px ui-monospace, Menlo, monospace';
  lines.slice(1).forEach((l, i) => g.fillText(l, 32, 100 + i * 34));
  return new Promise((resolve) =>
    c.toBlob(
      (b) => resolve(new File([b!], name, { type: 'image/png', lastModified })),
      'image/png',
    ),
  );
}
