import assert from 'node:assert/strict';
import test from 'node:test';
import { createSupabaseStorage } from './supabase-storage.js';

test('uploads to a public Supabase bucket and deletes the stored object', async () => {
  const requests = [];
  const storage = createSupabaseStorage({
    url: 'https://project.supabase.co/',
    serviceRoleKey: 'server-only-key',
    bucket: 'sipes-uploads',
    fetchImpl: async (url, options) => {
      requests.push({ url, options });
      return { ok: true, status: 200, text: async () => '' };
    },
  });

  const publicUrl = await storage.upload(
    { mimetype: 'image/jpeg', buffer: Buffer.from('image bytes') },
    'laporan/2026/12/test image.jpg',
  );

  assert.equal(
    publicUrl,
    'https://project.supabase.co/storage/v1/object/public/sipes-uploads/laporan/2026/12/test%20image.jpg',
  );
  assert.equal(requests[0].options.method, 'POST');
  assert.equal(requests[0].options.headers.Authorization, 'Bearer server-only-key');

  assert.equal(await storage.remove(publicUrl), true);
  assert.equal(requests[1].options.method, 'DELETE');
  assert.equal(
    requests[1].url,
    'https://project.supabase.co/storage/v1/object/sipes-uploads/laporan/2026/12/test%20image.jpg',
  );
});

test('rejects partial Supabase configuration and reports upload failures', async () => {
  assert.throws(
    () => createSupabaseStorage({ url: 'https://project.supabase.co', serviceRoleKey: '' }),
    /harus diatur bersamaan/,
  );

  const storage = createSupabaseStorage({
    url: 'https://project.supabase.co',
    serviceRoleKey: 'server-only-key',
    fetchImpl: async () => ({ ok: false, status: 403, text: async () => 'forbidden' }),
  });

  await assert.rejects(
    storage.upload({ mimetype: 'image/png', buffer: Buffer.from('image bytes') }, 'laporan/test.png'),
    (error) => error.status === 502 && /HTTP 403/.test(error.message),
  );
});
