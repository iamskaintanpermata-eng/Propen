function encodeObjectKey(key) {
  return key.split('/').map(encodeURIComponent).join('/');
}

export function createSupabaseStorage({ url, serviceRoleKey, bucket = 'sipes-uploads', fetchImpl = fetch }) {
  const baseUrl = (url || '').trim().replace(/\/+$/, '');
  const enabled = Boolean(baseUrl && serviceRoleKey);
  if (Boolean(baseUrl) !== Boolean(serviceRoleKey)) {
    throw new Error('SUPABASE_URL dan SUPABASE_SERVICE_ROLE_KEY harus diatur bersamaan.');
  }
  const publicPrefix = `${baseUrl}/storage/v1/object/public/${encodeURIComponent(bucket)}/`;

  async function upload(file, objectKey) {
    if (!enabled) throw new Error('Supabase Storage belum dikonfigurasi.');
    const encodedKey = encodeObjectKey(objectKey);
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodedKey}`, {
        method: 'POST',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
          'Content-Type': file.mimetype,
          'x-upsert': 'true',
        },
        body: file.buffer,
      });
    } catch (cause) {
      const error = new Error('Tidak dapat terhubung ke Supabase Storage.');
      error.status = 502;
      error.cause = cause;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`Foto gagal disimpan ke Supabase Storage (HTTP ${response.status}).`);
      error.status = 502;
      error.details = await response.text();
      throw error;
    }
    return `${publicPrefix}${encodedKey}`;
  }

  async function remove(publicUrl) {
    if (!enabled || !publicUrl?.startsWith(publicPrefix)) return false;
    const encodedKey = publicUrl.slice(publicPrefix.length).split('?')[0];
    const objectKey = encodedKey.split('/').map(decodeURIComponent).join('/');
    let response;
    try {
      response = await fetchImpl(`${baseUrl}/storage/v1/object/${encodeURIComponent(bucket)}/${encodeObjectKey(objectKey)}`, {
        method: 'DELETE',
        headers: {
          apikey: serviceRoleKey,
          Authorization: `Bearer ${serviceRoleKey}`,
        },
      });
    } catch (cause) {
      const error = new Error('Tidak dapat terhubung ke Supabase Storage untuk menghapus foto.');
      error.status = 502;
      error.cause = cause;
      throw error;
    }
    if (!response.ok) {
      const error = new Error(`Supabase Storage menolak penghapusan foto (HTTP ${response.status}).`);
      error.status = 502;
      error.details = await response.text();
      throw error;
    }
    return true;
  }

  return { enabled, publicPrefix, upload, remove };
}
