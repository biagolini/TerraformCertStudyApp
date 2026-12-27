import JSZip from 'jszip';
import { exportNoteMarkdown, exportNotesZip, imageFileNames, restoreStoredImagePaths, missingLocalImages, resolveMissingImages, storedImageRefs, withLocalImagePaths } from './note-export';

const BODY = [
  '# Storage',
  '![Bucket layout](note/n1/1a2b3c4d-layout.png)',
  'See ![external](https://example.com/a.png) and ![again](note/n1/1a2b3c4d-layout.png).',
  '![Other](note/n1/9f8e7d6c-layout.png)',
].join('\n');

describe('note export', () => {
  it('lists stored image refs once, skipping external URLs', () => {
    expect(storedImageRefs(BODY)).toEqual(['note/n1/1a2b3c4d-layout.png', 'note/n1/9f8e7d6c-layout.png']);
  });

  it('names images without the upload prefix and keeps names unique', () => {
    const names = imageFileNames(storedImageRefs(BODY));
    expect([...names.values()]).toEqual(['layout.png', 'layout-2.png']);
  });

  it('points image links at the img folder', () => {
    const names = imageFileNames(storedImageRefs(BODY));
    expect(withLocalImagePaths(BODY, names)).toContain('![Bucket layout](img/layout.png)');
    expect(withLocalImagePaths(BODY, names)).toContain('![Other](img/layout-2.png)');
    expect(withLocalImagePaths(BODY, names)).toContain('![external](https://example.com/a.png)');
  });

  it('exports a plain .md when there are no images', async () => {
    const file = await exportNoteMarkdown('My Notes', '# Title\ntext', async () => new Blob());
    expect(file.filename).toBe('my-notes.md');
  });

  it('exports a .zip with the images in img/ and rewritten links', async () => {
    const file = await exportNoteMarkdown('My Notes', BODY, async (ref) => new Blob([ref]));
    expect(file.filename).toBe('my-notes.zip');
    const zip = await JSZip.loadAsync(file.blob);
    expect(Object.keys(zip.files).sort()).toEqual(['img/', 'img/layout-2.png', 'img/layout.png', 'my-notes.md']);
    expect(await zip.file('my-notes.md')!.async('string')).toContain('](img/layout.png)');
  });

  it('keeps the original link for an image that fails to download', async () => {
    const file = await exportNoteMarkdown('n', BODY, async (ref) => {
      if (ref.includes('9f8e')) throw new Error('gone');
      return new Blob([ref]);
    });
    const zip = await JSZip.loadAsync(file.blob);
    expect(await zip.file('n.md')!.async('string')).toContain('![Other](note/n1/9f8e7d6c-layout.png)');
  });

  it('exports several notes in one zip with a shared img folder', async () => {
    const fetched: string[] = [];
    const file = await exportNotesZip(
      [
        { title: 'Storage', markdown: BODY },
        { title: 'Storage', markdown: 'Same picture ![x](note/n1/1a2b3c4d-layout.png)' },
        { title: 'Networking', markdown: '# VPC' },
      ],
      async (ref) => { fetched.push(ref); return new Blob([ref]); },
      'All notes',
    );
    expect(file.filename).toBe('all-notes.zip');
    const zip = await JSZip.loadAsync(file.blob);
    expect(Object.keys(zip.files).sort()).toEqual(['img/', 'img/layout-2.png', 'img/layout.png', 'networking.md', 'storage-2.md', 'storage.md']);
    expect(await zip.file('storage-2.md')!.async('string')).toContain('](img/layout.png)');
    // An image shared by two notes is downloaded once.
    expect(fetched).toHaveLength(2);
  });

  it('exports a zip without img folder when no note has images', async () => {
    const zip = await JSZip.loadAsync((await exportNotesZip([{ title: 'A', markdown: 'text' }], async () => new Blob())).blob);
    expect(Object.keys(zip.files)).toEqual(['a.md']);
  });

  it('points img/ links of a re-uploaded export back at the stored images', () => {
    const refs = storedImageRefs(BODY);
    const exported = withLocalImagePaths(BODY, imageFileNames(refs));
    expect(restoreStoredImagePaths(exported, refs)).toBe(BODY);
  });

  it('matches an image the multi-note export numbered differently, and leaves unknown links alone', () => {
    const refs = ['note/n2/1a2b3c4d-diagram.png'];
    expect(restoreStoredImagePaths('![d](img/diagram-2.png) ![x](img/other.png)', refs)).toBe('![d](note/n2/1a2b3c4d-diagram.png) ![x](img/other.png)');
  });

  it('lists img/ links the note does not store, and settles each one', () => {
    const md = 'A ![Flow diagram](img/flow.png) B ![](img/new.png) C ![Flow diagram](img/flow.png)';
    expect(missingLocalImages(md).map((m) => [m.file, m.alt])).toEqual([['flow.png', 'Flow diagram'], ['new.png', '']]);
    const out = resolveMissingImages(md, new Map([['img/new.png', 'note/n1/aa11bb22-new.png']]), (m) => `[missing ${m.file}: ${m.alt}]`);
    expect(out).toBe('A [missing flow.png: Flow diagram] B ![](note/n1/aa11bb22-new.png) C [missing flow.png: Flow diagram]');
  });
});
