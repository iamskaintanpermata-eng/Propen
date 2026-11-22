import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import bcrypt from 'bcryptjs';
import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';
import multer from 'multer';
import webPush from 'web-push';
import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const app = express();
const port = Number(process.env.PORT || 5000);
const jwtSecret = process.env.JWT_SECRET;
const baseDirectory = path.dirname(fileURLToPath(import.meta.url));
const uploadDirectory = path.resolve(process.cwd(), process.env.UPLOAD_DIR || '../uploads');
const frontendDirectory = path.resolve(baseDirectory, '../../frontend/dist');
const assignmentLoadPercent = Number(process.env.AUTO_ASSIGNMENT_LOAD_PERCENT || 80);
const assignmentDurationMs = 3 * 60 * 60 * 1000;
const maxBentorCapacity = 20;
const activeAssignmentStatuses = ['Diambil Sopir', 'Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'];
const unavailableFleetAssignmentStatuses = ['Menunggu Sopir', 'Terlambat', ...activeAssignmentStatuses];
const disposalName = process.env.OFFICIAL_DISPOSAL_NAME || 'PPST UNAND';
const disposalLatitude = process.env.OFFICIAL_DISPOSAL_LATITUDE === undefined || process.env.OFFICIAL_DISPOSAL_LATITUDE === ''
  ? null
  : Number(process.env.OFFICIAL_DISPOSAL_LATITUDE);
const disposalLongitude = process.env.OFFICIAL_DISPOSAL_LONGITUDE === undefined || process.env.OFFICIAL_DISPOSAL_LONGITUDE === ''
  ? null
  : Number(process.env.OFFICIAL_DISPOSAL_LONGITUDE);
const disposalRadiusMeters = Number(process.env.OFFICIAL_DISPOSAL_RADIUS_METERS || 100);
const hasDisposalCoordinates = Number.isFinite(disposalLatitude)
  && Number.isFinite(disposalLongitude)
  && disposalLatitude >= -90
  && disposalLatitude <= 90
  && disposalLongitude >= -180
  && disposalLongitude <= 180;
const vapidPublicKey = process.env.VAPID_PUBLIC_KEY || '';
const vapidPrivateKey = process.env.VAPID_PRIVATE_KEY || '';
const vapidSubject = process.env.VAPID_SUBJECT || 'mailto:admin@sipes-unand.local';
if (Boolean(vapidPublicKey) !== Boolean(vapidPrivateKey)) {
  throw new Error('VAPID_PUBLIC_KEY dan VAPID_PRIVATE_KEY harus diatur bersamaan.');
}
const pushNotificationsEnabled = Boolean(vapidPublicKey && vapidPrivateKey);
if (pushNotificationsEnabled) {
  webPush.setVapidDetails(vapidSubject, vapidPublicKey, vapidPrivateKey);
}
const allowedOrigins = (process.env.FRONTEND_ORIGIN || 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',')
  .map((origin) => origin.trim());

if (!jwtSecret || jwtSecret.length < 32 || /^(replace|change|your|example|default|secret|password)/i.test(jwtSecret)) {
  throw new Error('JWT_SECRET harus berupa nilai acak unik minimal 32 karakter; buat secret baru dan jangan gunakan placeholder.');
}

fs.mkdirSync(uploadDirectory, { recursive: true });
app.use(cors({ origin: allowedOrigins }));
app.use(express.json({ limit: '1mb' }));
app.use('/uploads', express.static(uploadDirectory, { dotfiles: 'deny', index: false }));
if (fs.existsSync(frontendDirectory)) {
  app.use(express.static(frontendDirectory));
  app.get('*', (request, response, next) => {
    if (request.path.startsWith('/api/') || request.path.startsWith('/uploads/')) {
      next();
      return;
    }
    response.sendFile(path.join(frontendDirectory, 'index.html'));
  });
}

const imageAndDocumentTypes = new Set(['image/jpeg', 'image/png', 'image/webp', 'application/pdf']);
const imageTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const uploadExtensions = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

function createUploadMiddleware(allowedTypes, category, typeError) {
  const uploadDates = new WeakMap();
  const storage = multer.diskStorage({
    destination: (request, _file, callback) => {
      const date = new Date();
      uploadDates.set(request, date);
      const directory = path.join(
        uploadDirectory,
        category,
        String(date.getUTCFullYear()),
        String(date.getUTCMonth() + 1).padStart(2, '0'),
      );
      fs.mkdir(directory, { recursive: true }, (error) => callback(error, directory));
    },
    filename: (request, file, callback) => {
      const date = uploadDates.get(request);
      if (!date) {
        callback(new Error('Tanggal unggahan tidak tersedia.'));
        return;
      }
      const datePrefix = date.toISOString().slice(0, 10).replaceAll('-', '');
      callback(null, `${datePrefix}-${crypto.randomUUID()}${uploadExtensions[file.mimetype] || ''}`);
    },
  });

  return multer({
    storage,
    limits: { fileSize: 8 * 1024 * 1024, files: 1 },
    fileFilter: (_request, file, callback) => {
      if (!allowedTypes.has(file.mimetype)) {
        callback(new Error(typeError));
        return;
      }
      callback(null, true);
    },
  }).single(category === 'laporan' ? 'lampiran' : 'foto');
}

const uploadReport = createUploadMiddleware(
  imageAndDocumentTypes,
  'laporan',
  'Format file tidak didukung. Gunakan JPG, PNG, WebP, atau PDF.',
);
const uploadCollectionPhoto = createUploadMiddleware(
  imageTypes,
  'penjemputan',
  'Bukti foto harus berformat JPG, PNG, atau WebP.',
);
const uploadDisposalPhoto = createUploadMiddleware(
  imageTypes,
  'pembuangan',
  'Bukti foto harus berformat JPG, PNG, atau WebP.',
);
const uploadProfilePhoto = createUploadMiddleware(
  imageTypes,
  'profil',
  'Foto profil harus berformat JPG, PNG, atau WebP.',
);

function publicUser(user) {
  return {
    id: user.id_pengguna,
    username: user.username,
    name: user.nama_lengkap,
    role: user.peran,
    phone: user.nomor_kontak,
    status: user.status_akun,
    profilePhoto: user.foto_profil,
  };
}

async function requireAuth(request, response, next) {
  const token = request.headers.authorization?.replace(/^Bearer\s+/i, '');
  if (!token) {
    response.status(401).json({ error: 'Silakan masuk untuk melanjutkan.' });
    return;
  }
  let claims;
  try {
    claims = jwt.verify(token, jwtSecret);
  } catch {
    response.status(401).json({ error: 'Sesi berakhir. Silakan masuk kembali.' });
    return;
  }
  try {
    const user = await prisma.pengguna.findUnique({ where: { id_pengguna: claims.id } });
    if (!user || user.status_akun !== 'aktif') {
      response.status(401).json({ error: 'Akun tidak aktif. Silakan hubungi administrator.' });
      return;
    }
    request.user = { id: user.id_pengguna, role: user.peran };
    next();
  } catch (error) {
    next(error);
  }
}

function allowRoles(...roles) {
  return (request, response, next) => {
    if (!roles.includes(request.user.role)) {
      response.status(403).json({ error: 'Akses tidak diizinkan untuk peran ini.' });
      return;
    }
    next();
  };
}

function validateInteger(value, label, { min = 1, max = 10000 } = {}) {
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw Object.assign(new Error(`${label} tidak valid.`), { status: 400 });
  }
  return number;
}

function parseVehicleDetails(vehicle) {
  const plateNumber = String(vehicle?.plateNumber || '').trim().toUpperCase();
  if (!/^[A-Z0-9][A-Z0-9 -]{1,18}[A-Z0-9]$/.test(plateNumber)) {
    throw Object.assign(new Error('Nomor plat harus berisi 3–20 karakter huruf, angka, spasi, atau tanda hubung.'), { status: 400 });
  }
  return {
    plat_nomor: plateNumber,
    kapasitas_maks_kantong: validateInteger(vehicle?.capacity, 'Kapasitas armada', { max: maxBentorCapacity }),
  };
}

async function anonymizeAccount(id) {
  const user = await prisma.pengguna.findUnique({ where: { id_pengguna: id } });
  if (!user || user.status_akun === 'dihapus') {
    throw Object.assign(new Error('Pengguna tidak ditemukan atau sudah dihapus.'), { status: 404 });
  }
  const activeAssignments = await prisma.penugasanPengangkutan.count({
    where: { id_sopir: id, status_tugas: { in: unavailableFleetAssignmentStatuses } },
  });
  if (activeAssignments) {
    throw Object.assign(new Error('Akun tidak dapat dihapus selama masih memiliki penugasan aktif.'), { status: 409 });
  }
  if (user.peran === 'admin') {
    const remainingAdmins = await prisma.pengguna.count({ where: { peran: 'admin', status_akun: { not: 'dihapus' } } });
    const activeAdmins = await prisma.pengguna.count({ where: { peran: 'admin', status_akun: 'aktif' } });
    if (remainingAdmins <= 1 || (user.status_akun === 'aktif' && activeAdmins <= 1)) {
      throw Object.assign(new Error('Administrator terakhir tidak dapat dihapus.'), { status: 409 });
    }
  }

  const replacementPassword = await bcrypt.hash(crypto.randomUUID(), 10);
  await prisma.$transaction(async (transaction) => {
    await transaction.armadaBentor.updateMany({
      where: { id_pemilik: id },
      data: { id_pemilik: null, status_operasional: 'perbaikan' },
    });
    await transaction.langgananPush.deleteMany({ where: { id_pengguna: id } });
    await transaction.pengguna.update({
      where: { id_pengguna: id },
      data: {
        username: `deleted-${id}`,
        nama_lengkap: 'Pengguna dihapus',
        nomor_kontak: '000000',
        password: replacementPassword,
        foto_profil: null,
        status_akun: 'dihapus',
      },
    });
  });
  if (user.foto_profil?.startsWith('/uploads/profil/')) {
    const photoPath = path.resolve(uploadDirectory, user.foto_profil.slice('/uploads/'.length));
    const relativePath = path.relative(uploadDirectory, photoPath);
    if (relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
      await fsPromises.unlink(photoPath).catch((error) => {
        if (error.code !== 'ENOENT') console.error('Failed to remove deleted account photo:', error);
      });
    }
  }
}

function attachmentUrl(request) {
  if (!request.file) return null;
  const relativePath = path.relative(uploadDirectory, request.file.path).split(path.sep).join('/');
  return `/uploads/${relativePath}`;
}

function discardUpload(request) {
  if (!request.file?.path) return;
  fsPromises.unlink(request.file.path).catch((error) => {
    if (error.code !== 'ENOENT') console.error('Failed to remove rejected upload:', error);
  });
}

async function validateUpload(file, allowedTypes) {
  if (!file || !allowedTypes.has(file.mimetype)) {
    throw Object.assign(new Error('Jenis file tidak didukung.'), { status: 400 });
  }
  const bytes = await fsPromises.readFile(file.path);
  const valid = file.mimetype === 'image/jpeg'
    ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : file.mimetype === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
      : file.mimetype === 'image/webp'
        ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
        : file.mimetype === 'application/pdf'
          ? bytes.toString('ascii', 0, 5) === '%PDF-'
          : false;
  if (!valid) {
    await fsPromises.unlink(file.path);
    throw Object.assign(new Error('Isi file tidak sesuai dengan format yang dipilih.'), { status: 400 });
  }
}

function reportInclude() {
  return {
    gedung: true,
    petugas: { select: { id_pengguna: true, nama_lengkap: true } },
    detail_penugasan: {
      include: { penugasan: { include: { sopir: { select: { nama_lengkap: true } }, bentor: true } } },
    },
  };
}

function distanceMeters(first, second) {
  const radians = (degrees) => degrees * Math.PI / 180;
  const latitudeDelta = radians(second.latitude - first.latitude);
  const longitudeDelta = radians(second.longitude - first.longitude);
  const value = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(first.latitude)) * Math.cos(radians(second.latitude)) * Math.sin(longitudeDelta / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(value), Math.sqrt(1 - value));
}

async function orderByShortestRoadRoute(reports) {
  const reportsByBuilding = new Map();
  for (const report of reports) {
    const buildingReports = reportsByBuilding.get(report.gedung.id_gedung) || [];
    buildingReports.push(report);
    reportsByBuilding.set(report.gedung.id_gedung, buildingReports);
  }
  const routeStops = [...reportsByBuilding.values()];
  if (routeStops.length < 2) return reports;

  const coordinates = [
    '-0.91542,100.45785',
    ...routeStops.map(([report]) => `${report.gedung.koordinat_long},${report.gedung.koordinat_lat}`),
    ...(hasDisposalCoordinates ? [`${disposalLongitude},${disposalLatitude}`] : []),
  ];
  const parameters = new URLSearchParams({ source: 'first', roundtrip: 'false', overview: 'false' });
  if (hasDisposalCoordinates) parameters.set('destination', 'last');

  let payload;
  try {
    const response = await fetch(
      `https://router.project-osrm.org/trip/v1/driving/${coordinates.join(';')}?${parameters}`,
      { signal: AbortSignal.timeout(10000) },
    );
    if (!response.ok) throw new Error(`Layanan rute merespons HTTP ${response.status}.`);
    payload = await response.json();
  } catch (error) {
    const reason = error instanceof Error ? error.message : 'kesalahan tidak diketahui';
    throw new Error(`Analisis lintasan jalan gagal: ${reason}`);
  }

  if (payload.code !== 'Ok' || !payload.trips?.length || !Array.isArray(payload.waypoints)) {
    throw new Error(`Analisis lintasan jalan gagal: ${payload.message || 'rute jaringan tidak tersedia.'}`);
  }

  const orderedReports = routeStops.map((buildingReports, index) => ({
    reports: buildingReports,
    waypointIndex: payload.waypoints[index + 1]?.waypoint_index,
  }));
  const waypointIndices = orderedReports.map(({ waypointIndex }) => waypointIndex);
  if (
    waypointIndices.some((index) => !Number.isInteger(index) || index < 1 || index > routeStops.length)
  ) {
    throw new Error('Analisis lintasan jalan menghasilkan urutan titik yang tidak valid.');
  }

  return orderedReports
    .sort((first, second) => first.waypointIndex - second.waypointIndex)
    .flatMap(({ reports: buildingReports }) => buildingReports);
}

async function createAutomaticAssignmentsNow() {
  if (!Number.isInteger(assignmentLoadPercent) || assignmentLoadPercent < 1 || assignmentLoadPercent > 100) {
    throw new Error('AUTO_ASSIGNMENT_LOAD_PERCENT harus berupa bilangan bulat antara 1 dan 100.');
  }

  const [pendingReports, availableVehicles] = await Promise.all([
    prisma.laporanSampah.findMany({
      where: { status_laporan: { in: ['Menunggu Akumulasi', 'Menunggu Penugasan'] } },
      include: { gedung: true },
      orderBy: { tanggal_lapor: 'asc' },
    }),
    prisma.armadaBentor.findMany({
      where: {
        status_operasional: 'tersedia',
        penugasan: { none: { status_tugas: { in: unavailableFleetAssignmentStatuses } } },
      },
      orderBy: { kapasitas_maks_kantong: 'asc' },
    }),
  ]);
  const remainingReports = [...pendingReports];
  const createdAssignments = [];

  for (const vehicle of availableVehicles) {
    let totalBags = 0;
    const selectedReports = [];
    const vehicleCapacity = Math.min(vehicle.kapasitas_maks_kantong, maxBentorCapacity);
    for (const report of remainingReports) {
      if (totalBags + report.jumlah_kantong <= vehicleCapacity) {
        selectedReports.push(report);
        totalBags += report.jumlah_kantong;
      }
    }
    const minimumLoad = Math.ceil(vehicleCapacity * assignmentLoadPercent / 100);
    if (totalBags < minimumLoad || selectedReports.length === 0) continue;

    const orderedReports = await orderByShortestRoadRoute(selectedReports);
    const taskId = `TRX-${crypto.randomBytes(8).toString('hex').toUpperCase()}`;
    const assignment = await prisma.$transaction(async (transaction) => {
      const task = await transaction.penugasanPengangkutan.create({
        data: {
          id_penugasan: taskId,
          id_bentor: vehicle.id_bentor,
          total_rencana_kantong: totalBags,
          nama_lokasi_tpa_target: disposalName,
          status_tugas: 'Menunggu Sopir',
          detail_penugasan: {
            create: orderedReports.map((report, index) => ({
              id_detail: `DET-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
              id_laporan: report.id_laporan,
              urutan_singgah: index + 1,
            })),
          },
        },
        include: {
          sopir: { select: { id_pengguna: true, nama_lengkap: true } },
          bentor: true,
          detail_penugasan: { include: { laporan: { include: { gedung: true } } } },
        },
      });
      await transaction.laporanSampah.updateMany({
        where: { id_laporan: { in: orderedReports.map((report) => report.id_laporan) } },
        data: { status_laporan: 'Masuk Penugasan' },
      });
      await transaction.armadaBentor.update({
        where: { id_bentor: vehicle.id_bentor },
        data: { status_operasional: 'beroperasi' },
      });
      return task;
    }, { maxWait: 10000, timeout: 20000 });

    createdAssignments.push(assignment);
    const selectedIds = new Set(selectedReports.map((report) => report.id_laporan));
    for (let index = remainingReports.length - 1; index >= 0; index -= 1) {
      if (selectedIds.has(remainingReports[index].id_laporan)) remainingReports.splice(index, 1);
    }
  }

  return createdAssignments;
}

async function expireOverdueAssignmentsNow() {
  const now = new Date();
  const overdueAssignments = await prisma.penugasanPengangkutan.findMany({
    where: {
      status_tugas: { in: activeAssignmentStatuses },
      batas_waktu: { lte: now },
    },
    include: {
      detail_penugasan: {
        include: { laporan: { include: { gedung: true } } },
      },
    },
  });
  const reopenedAssignments = [];

  for (const assignment of overdueAssignments) {
    const expired = await prisma.$transaction(async (transaction) => {
      const expired = await transaction.penugasanPengangkutan.updateMany({
        where: {
          id_penugasan: assignment.id_penugasan,
          id_sopir: { not: null },
          status_tugas: { in: activeAssignmentStatuses },
          batas_waktu: { lte: now },
        },
        data: {
          id_sopir: null,
          status_tugas: 'Terlambat',
          waktu_diambil: null,
          koordinat_lat_sopir: null,
          koordinat_long_sopir: null,
          waktu_lokasi_sopir: null,
        },
      });
      if (expired.count === 0) return false;

      const anotherActiveAssignment = await transaction.penugasanPengangkutan.findFirst({
        where: {
          id_bentor: assignment.id_bentor,
          id_penugasan: { not: assignment.id_penugasan },
          status_tugas: { in: unavailableFleetAssignmentStatuses },
        },
        select: { id_penugasan: true },
      });
      if (!anotherActiveAssignment) {
        await transaction.armadaBentor.updateMany({
          where: { id_bentor: assignment.id_bentor, status_operasional: 'beroperasi' },
          data: { status_operasional: 'tersedia' },
        });
      }
      return true;
    }, { maxWait: 10000, timeout: 20000 });
    if (expired) reopenedAssignments.push(assignment);
  }

  notifyDriversAboutAssignments(reopenedAssignments, { reopened: true }).catch((error) => {
    console.error('Gagal mengirim notifikasi penugasan yang tersedia kembali:', error);
  });
}

let assignmentExpiration = Promise.resolve();
function expireOverdueAssignments() {
  const expiration = assignmentExpiration.then(expireOverdueAssignmentsNow);
  assignmentExpiration = expiration.catch((error) => {
    console.error('Gagal melepas penugasan yang melewati batas waktu:', error);
  });
  return expiration;
}

async function notifyDriversAboutAssignments(assignments, { reopened = false } = {}) {
  if (!pushNotificationsEnabled || assignments.length === 0) return;
  let subscriptions;
  try {
    subscriptions = await prisma.langgananPush.findMany();
  } catch (error) {
    console.error('Gagal membaca langganan notifikasi push:', error);
    return;
  }
  await Promise.all(subscriptions.map(async (subscription) => {
    for (const assignment of assignments) {
      try {
        const buildings = [...new Set(assignment.detail_penugasan.map((detail) => detail.laporan.gedung.nama_gedung))];
        await webPush.sendNotification({
          endpoint: subscription.endpoint,
          keys: { p256dh: subscription.p256dh, auth: subscription.auth },
        }, JSON.stringify({
          title: reopened ? 'Penugasan tersedia kembali' : 'Penugasan pengangkutan baru',
          body: `${reopened ? 'Batas waktu sebelumnya habis. ' : ''}${assignment.total_rencana_kantong} kantong sampah di ${buildings.join(', ')}. Buka SIPES untuk mengambil tugas.`,
          url: '/?page=Penugasan',
          tag: `assignment-${assignment.id_penugasan}`,
        }));
      } catch (error) {
        if (error.statusCode === 404 || error.statusCode === 410) {
          await prisma.langgananPush.deleteMany({ where: { id_langganan: subscription.id_langganan } }).catch((deleteError) => {
            console.error(`Gagal menghapus langganan push yang kedaluwarsa ${subscription.id_langganan}:`, deleteError);
          });
          return;
        }
        console.error(`Gagal mengirim notifikasi push untuk langganan ${subscription.id_langganan}:`, error);
      }
    }
  }));
}

let assignmentGeneration = Promise.resolve();
function generateAutomaticAssignments() {
  const generation = assignmentGeneration.then(async () => {
    const assignments = await createAutomaticAssignmentsNow();
    await notifyDriversAboutAssignments(assignments);
    return assignments;
  });
  assignmentGeneration = generation.catch((error) => {
    console.error('Gagal membuat penugasan otomatis:', error);
  });
  return generation;
}

app.get('/api/health', (_request, response) => response.json({ status: 'ok', service: 'SIPES UNAND API' }));

app.get('/api/config', requireAuth, (_request, response) => {
  const hasValidDisposal = hasDisposalCoordinates
    && Number.isFinite(disposalRadiusMeters)
    && disposalRadiusMeters > 0;
  response.json({
    assignmentLoadPercent,
    officialDisposal: hasValidDisposal
      ? { name: disposalName, latitude: disposalLatitude, longitude: disposalLongitude, radiusMeters: disposalRadiusMeters }
      : null,
  });
});

app.get('/api/push/config', requireAuth, allowRoles('sopir_bentor'), (_request, response) => {
  response.json({ enabled: pushNotificationsEnabled, publicKey: pushNotificationsEnabled ? vapidPublicKey : null });
});

app.post('/api/push/subscriptions', requireAuth, allowRoles('sopir_bentor'), async (request, response, next) => {
  try {
    if (!pushNotificationsEnabled) {
      response.status(503).json({ error: 'Notifikasi push belum dikonfigurasi oleh administrator.' });
      return;
    }
    const endpoint = String(request.body?.endpoint || '').trim();
    const p256dh = String(request.body?.keys?.p256dh || '').trim();
    const auth = String(request.body?.keys?.auth || '').trim();
    let parsedEndpoint;
    try {
      parsedEndpoint = new URL(endpoint);
    } catch {
      response.status(400).json({ error: 'Alamat langganan notifikasi tidak valid.' });
      return;
    }
    const allowedPushHost = parsedEndpoint.hostname === 'fcm.googleapis.com'
      || parsedEndpoint.hostname.endsWith('.fcm.googleapis.com')
      || parsedEndpoint.hostname.endsWith('.push.services.mozilla.com')
      || parsedEndpoint.hostname.endsWith('.push.apple.com')
      || parsedEndpoint.hostname.endsWith('.notify.windows.com');
    const validKeys = /^[A-Za-z0-9_-]+$/.test(p256dh)
      && p256dh.length >= 20
      && p256dh.length <= 200
      && /^[A-Za-z0-9_-]+$/.test(auth)
      && auth.length >= 16
      && auth.length <= 100;
    if (parsedEndpoint.protocol !== 'https:' || parsedEndpoint.username || parsedEndpoint.password
      || !allowedPushHost || endpoint.length > 2048 || !validKeys) {
      response.status(400).json({ error: 'Alamat atau kunci langganan notifikasi tidak valid.' });
      return;
    }
    await prisma.langgananPush.upsert({
      where: { endpoint },
      create: {
        id_pengguna: request.user.id,
        endpoint,
        p256dh,
        auth,
      },
      update: {
        id_pengguna: request.user.id,
        p256dh,
        auth,
      },
    });
    response.status(201).json({ message: 'Notifikasi tugas berhasil diaktifkan pada perangkat ini.' });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/push/subscriptions', requireAuth, allowRoles('sopir_bentor'), async (request, response, next) => {
  try {
    const endpoint = String(request.body?.endpoint || '').trim();
    if (!endpoint || endpoint.length > 2048) {
      response.status(400).json({ error: 'Alamat langganan notifikasi tidak valid.' });
      return;
    }
    await prisma.langgananPush.deleteMany({
      where: { id_pengguna: request.user.id, endpoint },
    });
    response.json({ message: 'Notifikasi tugas dinonaktifkan pada perangkat ini.' });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/login', async (request, response, next) => {
  try {
    const username = String(request.body?.username || '').trim();
    const password = String(request.body?.password || '');
    if (!username || !password || username.length > 80 || password.length > 200) {
      response.status(400).json({ error: 'Nama pengguna dan kata sandi wajib diisi.' });
      return;
    }
    const user = await prisma.pengguna.findUnique({ where: { username } });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      response.status(401).json({ error: 'Nama pengguna atau kata sandi salah.' });
      return;
    }
    if (user.status_akun !== 'aktif') {
      response.status(403).json({
        error: user.status_akun === 'ditolak'
          ? 'Pendaftaran belum disetujui. Silakan hubungi administrator.'
          : 'Pendaftaran Anda sedang menunggu persetujuan administrator.',
      });
      return;
    }
    const token = jwt.sign({ id: user.id_pengguna, role: user.peran }, jwtSecret, { expiresIn: '8h' });
    response.json({ token, user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/register', async (request, response, next) => {
  try {
    const username = String(request.body?.username || '').trim();
    const name = String(request.body?.name || '').trim();
    const phone = String(request.body?.phone || '').trim();
    const password = String(request.body?.password || '');
    const role = String(request.body?.role || '');
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)) {
      response.status(400).json({ error: 'Username harus 3–50 karakter dan hanya boleh berisi huruf, angka, titik, garis bawah, atau tanda hubung.' });
      return;
    }
    if (name.length < 2 || name.length > 100 || phone.length < 6 || phone.length > 20) {
      response.status(400).json({ error: 'Nama lengkap dan nomor kontak harus diisi dengan benar.' });
      return;
    }
    if (password.length < 8 || password.length > 200) {
      response.status(400).json({ error: 'Kata sandi harus terdiri dari 8–200 karakter.' });
      return;
    }
    if (!['petugas_gedung', 'sopir_bentor'].includes(role)) {
      response.status(400).json({ error: 'Pilih peran petugas gedung atau sopir bentor.' });
      return;
    }
    let vehicle = null;
    if (role === 'sopir_bentor') {
      vehicle = parseVehicleDetails(request.body?.vehicle);
    } else if (request.body?.vehicle) {
      response.status(400).json({ error: 'Data armada hanya dapat disertakan pada pendaftaran sopir bentor.' });
      return;
    }
    const existing = await prisma.pengguna.findUnique({ where: { username } });
    if (existing) {
      response.status(409).json({ error: 'Username sudah digunakan. Silakan pilih username lain.' });
      return;
    }
    if (vehicle && await prisma.armadaBentor.findUnique({ where: { plat_nomor: vehicle.plat_nomor } })) {
      response.status(409).json({ error: 'Nomor plat armada sudah terdaftar.' });
      return;
    }
    const userId = `USR-${crypto.randomBytes(5).toString('hex')}`;
    await prisma.$transaction(async (transaction) => {
      await transaction.pengguna.create({
        data: {
          id_pengguna: userId,
          username,
          password: await bcrypt.hash(password, 10),
          nama_lengkap: name,
          nomor_kontak: phone,
          peran: role,
          status_akun: 'menunggu',
        },
      });
      if (vehicle) {
        await transaction.armadaBentor.create({
          data: {
            id_bentor: `BTR-${crypto.randomBytes(3).toString('hex')}`,
            id_pemilik: userId,
            ...vehicle,
            status_operasional: 'tersedia',
          },
        });
      }
    });
    response.status(201).json({ message: 'Pendaftaran berhasil dikirim dan menunggu persetujuan administrator.' });
  } catch (error) {
    next(error);
  }
});

app.get('/api/auth/me', requireAuth, async (request, response, next) => {
  try {
    const user = await prisma.pengguna.findUnique({ where: { id_pengguna: request.user.id } });
    if (!user) {
      response.status(401).json({ error: 'Akun tidak lagi tersedia.' });
      return;
    }
    response.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.post('/api/auth/profile/photo', requireAuth, uploadProfilePhoto, async (request, response, next) => {
  try {
    if (!request.file) {
      response.status(400).json({ error: 'Pilih foto profil terlebih dahulu.' });
      return;
    }
    await validateUpload(request.file, imageTypes);
    const user = await prisma.pengguna.findUnique({
      where: { id_pengguna: request.user.id },
      select: { foto_profil: true },
    });
    if (!user) {
      discardUpload(request);
      response.status(404).json({ error: 'Akun tidak lagi tersedia.' });
      return;
    }
    const updatedUser = await prisma.pengguna.update({
      where: { id_pengguna: request.user.id },
      data: { foto_profil: attachmentUrl(request) },
    });
    const previousPhoto = user.foto_profil;
    if (previousPhoto?.startsWith('/uploads/profil/')) {
      const previousPath = path.resolve(uploadDirectory, previousPhoto.slice('/uploads/'.length));
      const relativePath = path.relative(uploadDirectory, previousPath);
      if (relativePath && !relativePath.startsWith('..') && !path.isAbsolute(relativePath)) {
        await fsPromises.unlink(previousPath).catch((error) => {
          if (error.code !== 'ENOENT') console.error('Failed to remove replaced profile photo:', error);
        });
      }
    }
    response.json({ user: publicUser(updatedUser) });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/auth/profile', requireAuth, async (request, response, next) => {
  try {
    const name = String(request.body?.name || '').trim();
    const phone = String(request.body?.phone || '').trim();
    const currentPassword = String(request.body?.currentPassword || '');
    const newPassword = String(request.body?.newPassword || '');
    if (name.length < 2 || name.length > 100 || phone.length < 6 || phone.length > 20) {
      response.status(400).json({ error: 'Nama lengkap dan nomor kontak harus diisi dengan benar.' });
      return;
    }
    const user = await prisma.pengguna.findUnique({ where: { id_pengguna: request.user.id } });
    if (!user) {
      response.status(404).json({ error: 'Akun tidak lagi tersedia.' });
      return;
    }
    const data = { nama_lengkap: name, nomor_kontak: phone };
    if (newPassword) {
      if (newPassword.length < 8 || newPassword.length > 200) {
        response.status(400).json({ error: 'Kata sandi baru harus terdiri dari 8–200 karakter.' });
        return;
      }
      if (!currentPassword || !(await bcrypt.compare(currentPassword, user.password))) {
        response.status(400).json({ error: 'Kata sandi saat ini tidak sesuai.' });
        return;
      }
      data.password = await bcrypt.hash(newPassword, 10);
    }
    const updatedUser = await prisma.pengguna.update({
      where: { id_pengguna: request.user.id },
      data,
    });
    response.json({ user: publicUser(updatedUser) });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/auth/account', requireAuth, async (request, response, next) => {
  try {
    const password = String(request.body?.password || '');
    const user = await prisma.pengguna.findUnique({ where: { id_pengguna: request.user.id } });
    if (!user || !(await bcrypt.compare(password, user.password))) {
      response.status(400).json({ error: 'Kata sandi tidak sesuai.' });
      return;
    }
    await anonymizeAccount(user.id_pengguna);
    response.json({ message: 'Akun dihapus dan data operasional tetap dipertahankan.' });
  } catch (error) {
    next(error);
  }
});

app.post('/api/admin/users', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const username = String(request.body?.username || '').trim();
    const name = String(request.body?.name || '').trim();
    const phone = String(request.body?.phone || '').trim();
    const password = String(request.body?.password || '');
    const role = String(request.body?.role || '');
    const status = String(request.body?.status || '');
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)
      || name.length < 2 || name.length > 100
      || phone.length < 6 || phone.length > 20
      || password.length < 8 || password.length > 200
      || !['admin', 'petugas_gedung', 'sopir_bentor'].includes(role)
      || !['aktif', 'menunggu', 'ditolak'].includes(status)) {
      response.status(400).json({ error: 'Username, kata sandi, data pengguna, peran, atau status tidak valid.' });
      return;
    }
    const user = await prisma.pengguna.create({
      data: {
        id_pengguna: `USR-${crypto.randomBytes(5).toString('hex')}`,
        username,
        password: await bcrypt.hash(password, 10),
        nama_lengkap: name,
        nomor_kontak: phone,
        peran: role,
        status_akun: status,
      },
    });
    response.status(201).json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/admin/users', requireAuth, allowRoles('admin'), async (_request, response, next) => {
  try {
    const users = await prisma.pengguna.findMany({
      select: {
        id_pengguna: true,
        username: true,
        nama_lengkap: true,
        nomor_kontak: true,
        peran: true,
        status_akun: true,
        created_at: true,
        armada_dikelola: {
          select: { id_bentor: true, plat_nomor: true, status_operasional: true },
        },
      },
      orderBy: [{ status_akun: 'asc' }, { created_at: 'desc' }],
    });
    response.json({
      users: users.map((user) => ({
        id: user.id_pengguna,
        username: user.username,
        name: user.nama_lengkap,
        phone: user.nomor_kontak,
        role: user.peran,
        status: user.status_akun,
        createdAt: user.created_at,
        vehicles: user.armada_dikelola,
      })),
    });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/admin/users/:id', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const { id } = request.params;
    const username = String(request.body?.username || '').trim();
    const name = String(request.body?.name || '').trim();
    const phone = String(request.body?.phone || '').trim();
    const password = String(request.body?.password || '');
    const role = String(request.body?.role || '');
    const status = String(request.body?.status || '');
    if (id === request.user.id) {
      response.status(400).json({ error: 'Akun administrator yang sedang digunakan tidak dapat diubah dari halaman ini.' });
      return;
    }
    if (!/^[a-zA-Z0-9._-]{3,50}$/.test(username)
      || name.length < 2 || name.length > 100
      || phone.length < 6 || phone.length > 20
      || (password && (password.length < 8 || password.length > 200))
      || !['admin', 'petugas_gedung', 'sopir_bentor'].includes(role)
      || !['aktif', 'menunggu', 'ditolak'].includes(status)) {
      response.status(400).json({ error: 'Username, kata sandi, data pengguna, peran, atau status tidak valid.' });
      return;
    }
    const target = await prisma.pengguna.findUnique({ where: { id_pengguna: id } });
    if (!target || target.status_akun === 'dihapus') {
      response.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    if (target.peran === 'admin' && target.status_akun === 'aktif' && (status !== 'aktif' || role !== 'admin')) {
      const activeAdmins = await prisma.pengguna.count({ where: { peran: 'admin', status_akun: 'aktif' } });
      if (activeAdmins <= 1) {
        response.status(409).json({ error: 'Administrator aktif terakhir tidak dapat dinonaktifkan.' });
        return;
      }
    }
    if (role !== 'sopir_bentor') {
      const ownedVehicles = await prisma.armadaBentor.count({ where: { id_pemilik: id } });
      if (ownedVehicles) {
        response.status(409).json({ error: 'Pindahkan atau hapus armada milik pengguna sebelum mengubah perannya.' });
        return;
      }
    }
    const data = {
      username,
      nama_lengkap: name,
      nomor_kontak: phone,
      peran: role,
      status_akun: status,
    };
    if (password) data.password = await bcrypt.hash(password, 10);
    const user = await prisma.pengguna.update({ where: { id_pengguna: id }, data });
    response.json({ user: publicUser(user) });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/admin/users/:id', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    if (request.params.id === request.user.id) {
      response.status(400).json({ error: 'Gunakan menu Profil Saya untuk menghapus akun sendiri.' });
      return;
    }
    await anonymizeAccount(request.params.id);
    response.json({ message: 'Akun dihapus dan data operasional tetap dipertahankan.' });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/admin/users/:id/access', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const role = String(request.body?.role || '');
    const status = String(request.body?.status || '');
    if (request.params.id === request.user.id) {
      response.status(400).json({ error: 'Akun administrator yang sedang digunakan tidak dapat diubah dari halaman ini.' });
      return;
    }
    if (!['petugas_gedung', 'sopir_bentor'].includes(role) || !['aktif', 'ditolak'].includes(status)) {
      response.status(400).json({ error: 'Peran atau status akses tidak valid.' });
      return;
    }
    const target = await prisma.pengguna.findUnique({ where: { id_pengguna: request.params.id } });
    if (!target || target.peran === 'admin') {
      response.status(404).json({ error: 'Pengguna tidak ditemukan.' });
      return;
    }
    if (role !== 'sopir_bentor') {
      const ownedVehicles = await prisma.armadaBentor.count({ where: { id_pemilik: target.id_pengguna } });
      if (ownedVehicles) {
        response.status(409).json({ error: 'Pindahkan atau hapus armada milik pengguna sebelum mengubah perannya.' });
        return;
      }
    }
    const updatedUser = await prisma.pengguna.update({
      where: { id_pengguna: target.id_pengguna },
      data: { peran: role, status_akun: status },
    });
    response.json({ user: publicUser(updatedUser) });
  } catch (error) {
    next(error);
  }
});

app.get('/api/gedung', requireAuth, async (_request, response, next) => {
  try {
    const buildings = await prisma.gedung.findMany({
      include: {
        laporan_sampah: {
          orderBy: { tanggal_lapor: 'desc' },
          take: 1,
          select: { jumlah_kantong: true, kondisi_sampah: true, status_laporan: true },
        },
      },
      orderBy: { nama_gedung: 'asc' },
    });
    response.json({ buildings });
  } catch (error) {
    next(error);
  }
});

app.get('/api/dashboard', requireAuth, async (request, response, next) => {
  try {
    await expireOverdueAssignments();
    const where = request.user.role === 'petugas_gedung'
      ? { id_petugas: request.user.id }
      : request.user.role === 'sopir_bentor'
        ? { detail_penugasan: { some: { penugasan: { id_sopir: request.user.id } } } }
        : {};
    const [reports, activeTasks, fleet, recentDisposals] = await Promise.all([
      prisma.laporanSampah.findMany({ where, include: { gedung: true }, orderBy: { tanggal_lapor: 'desc' }, take: 100 }),
      prisma.penugasanPengangkutan.count({
        where: request.user.role === 'sopir_bentor'
          ? { id_sopir: request.user.id, status_tugas: { in: activeAssignmentStatuses } }
          : { status_tugas: { in: ['Menunggu Sopir', 'Terlambat', ...activeAssignmentStatuses] } },
      }),
      request.user.role === 'admin' ? prisma.armadaBentor.findMany({ orderBy: { plat_nomor: 'asc' } }) : [],
      request.user.role === 'admin' ? prisma.logPembuanganAkhir.count({ where: { status_verifikasi: 'Terverifikasi' } }) : 0,
    ]);
    response.json({
      totalReports: reports.length,
      waiting: reports.filter((report) => ['Menunggu Akumulasi', 'Menunggu Penugasan'].includes(report.status_laporan)).length,
      assigned: reports.filter((report) => ['Masuk Penugasan', 'Dijemput', 'Ditugaskan'].includes(report.status_laporan)).length,
      completed: reports.filter((report) => report.status_laporan === 'Selesai').length,
      activeTasks,
      fleet,
      verifiedDisposals: recentDisposals,
      reports: reports.slice(0, 10),
    });
  } catch (error) {
    next(error);
  }
});

app.get('/api/laporan', requireAuth, async (request, response, next) => {
  try {
    const where = request.user.role === 'petugas_gedung'
      ? { id_petugas: request.user.id }
      : request.user.role === 'sopir_bentor'
        ? { detail_penugasan: { some: { penugasan: { id_sopir: request.user.id } } } }
        : {};
    const reports = await prisma.laporanSampah.findMany({
      where,
      include: reportInclude(),
      orderBy: { tanggal_lapor: 'desc' },
    });
    response.json({ reports });
  } catch (error) {
    next(error);
  }
});

app.post(
  '/api/laporan',
  requireAuth,
  allowRoles('petugas_gedung'),
  uploadReport,
  async (request, response, next) => {
    try {
      if (request.file) await validateUpload(request.file, imageAndDocumentTypes);
      const buildingId = String(request.body.id_gedung || '');
      const bags = validateInteger(request.body.jumlah_kantong, 'Jumlah kantong', { max: 500 });
      const condition = String(request.body.kondisi_sampah || '');
      if (!['Normal', 'Hampir Penuh', 'Penuh', 'Mendesak'].includes(condition)) {
        discardUpload(request);
        response.status(400).json({ error: 'Kondisi sampah tidak valid.' });
        return;
      }
      const building = await prisma.gedung.findUnique({ where: { id_gedung: buildingId } });
      if (!building) {
        discardUpload(request);
        response.status(400).json({ error: 'Gedung tidak ditemukan.' });
        return;
      }
      const maxFleetCapacity = await prisma.armadaBentor.aggregate({ _max: { kapasitas_maks_kantong: true } });
      const reportCapacityLimit = Math.min(
        maxBentorCapacity,
        maxFleetCapacity._max.kapasitas_maks_kantong ?? maxBentorCapacity,
      );
      if (bags > reportCapacityLimit) {
        discardUpload(request);
        response.status(400).json({ error: `Jumlah melebihi kapasitas maksimal bentor (${reportCapacityLimit} kantong). Bagi volume menjadi beberapa laporan.` });
        return;
      }
      const report = await prisma.laporanSampah.create({
        data: {
          id_laporan: `LAP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
          id_gedung: buildingId,
          id_petugas: request.user.id,
          jumlah_kantong: bags,
          kondisi_sampah: condition,
          catatan: String(request.body.catatan || '').trim() || null,
          url_foto_sampah: attachmentUrl(request),
          status_laporan: 'Menunggu Akumulasi',
        },
      });
      await expireOverdueAssignments();
      await generateAutomaticAssignments();
      const currentReport = await prisma.laporanSampah.findUnique({
        where: { id_laporan: report.id_laporan },
        include: reportInclude(),
      });
      response.status(201).json({ report: currentReport });
    } catch (error) {
      next(error);
    }
  },
);

app.get('/api/penugasan', requireAuth, async (request, response, next) => {
  try {
    await expireOverdueAssignments();
    const where = request.user.role === 'sopir_bentor'
      ? { OR: [{ id_sopir: request.user.id }, { id_sopir: null, status_tugas: { in: ['Menunggu Sopir', 'Terlambat'] } }] }
      : {};
    const assignments = await prisma.penugasanPengangkutan.findMany({
      where,
      include: {
        sopir: { select: { id_pengguna: true, nama_lengkap: true } },
        bentor: true,
        detail_penugasan: { include: { laporan: { include: { gedung: true } }, log_penjemputan: true }, orderBy: { urutan_singgah: 'asc' } },
        log_pembuangan_akhir: true,
      },
      orderBy: { tanggal_penugasan: 'desc' },
    });
    response.json({ assignments });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/penugasan/:id/ambil', requireAuth, allowRoles('sopir_bentor'), async (request, response, next) => {
  try {
    await expireOverdueAssignments();
    await prisma.$transaction(async (transaction) => {
      const activeAssignment = await transaction.penugasanPengangkutan.findFirst({
        where: {
          id_sopir: request.user.id,
          status_tugas: { in: activeAssignmentStatuses },
        },
      });
      if (activeAssignment) throw Object.assign(new Error('Selesaikan penugasan aktif sebelum mengambil tugas lain.'), { status: 409 });
      const availableAssignment = await transaction.penugasanPengangkutan.findFirst({
        where: {
          id_penugasan: request.params.id,
          id_sopir: null,
          status_tugas: { in: ['Menunggu Sopir', 'Terlambat'] },
        },
        select: { id_bentor: true },
      });
      if (!availableAssignment) {
        throw Object.assign(new Error('Penugasan sudah diambil sopir lain atau tidak lagi tersedia.'), { status: 409 });
      }
      const remainingStops = await transaction.detailPenugasan.count({
        where: { id_penugasan: request.params.id, status_singgah: 'Menunggu' },
      });
      const claimedAt = new Date();
      const assignment = await transaction.penugasanPengangkutan.updateMany({
        where: {
          id_penugasan: request.params.id,
          id_sopir: null,
          status_tugas: { in: ['Menunggu Sopir', 'Terlambat'] },
        },
        data: {
          id_sopir: request.user.id,
          status_tugas: remainingStops === 0 ? 'Menuju Pembuangan' : 'Diambil Sopir',
          waktu_diambil: claimedAt,
          batas_waktu: new Date(claimedAt.getTime() + assignmentDurationMs),
          koordinat_lat_sopir: null,
          koordinat_long_sopir: null,
          waktu_lokasi_sopir: null,
        },
      });
      if (assignment.count === 0) {
        throw Object.assign(new Error('Penugasan sudah diambil sopir lain atau tidak lagi tersedia.'), { status: 409 });
      }
      await transaction.armadaBentor.update({
        where: { id_bentor: availableAssignment.id_bentor },
        data: { status_operasional: 'beroperasi' },
      });
    });
    const claimed = await prisma.penugasanPengangkutan.findUnique({
      where: { id_penugasan: request.params.id },
      include: { sopir: { select: { id_pengguna: true, nama_lengkap: true } }, bentor: true },
    });
    response.json({ assignment: claimed });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/penugasan/:id/status', requireAuth, allowRoles('sopir_bentor'), async (request, response, next) => {
  try {
    await expireOverdueAssignments();
    const task = await prisma.penugasanPengangkutan.findFirst({
      where: { id_penugasan: request.params.id, id_sopir: request.user.id },
    });
    if (!task) {
      response.status(404).json({ error: 'Penugasan tidak ditemukan atau belum diambil oleh Anda.' });
      return;
    }
    const status = String(request.body?.status || '');
    if (status !== 'Dalam Perjalanan' || task.status_tugas !== 'Diambil Sopir') {
      response.status(409).json({ error: 'Ambil penugasan terlebih dahulu sebelum menjalankan perjalanan.' });
      return;
    }
    const updated = await prisma.penugasanPengangkutan.updateMany({
      where: {
        id_penugasan: task.id_penugasan,
        id_sopir: request.user.id,
        status_tugas: 'Diambil Sopir',
        batas_waktu: { gt: new Date() },
      },
      data: { status_tugas: status },
    });
    if (updated.count === 0) {
      await expireOverdueAssignments();
      response.status(409).json({ error: 'Batas waktu penugasan telah habis. Tugas dilepas agar dapat diambil kembali.' });
      return;
    }
    response.json({ assignment: await prisma.penugasanPengangkutan.findUnique({ where: { id_penugasan: task.id_penugasan } }) });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/penugasan/:id/lokasi', requireAuth, allowRoles('sopir_bentor'), async (request, response, next) => {
  try {
    await expireOverdueAssignments();
    const latitude = Number(request.body?.latitude);
    const longitude = Number(request.body?.longitude);
    if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      response.status(400).json({ error: 'Koordinat GPS tidak valid.' });
      return;
    }
    const updated = await prisma.penugasanPengangkutan.updateMany({
      where: {
        id_penugasan: request.params.id,
        id_sopir: request.user.id,
        status_tugas: { in: ['Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan'] },
        batas_waktu: { gt: new Date() },
      },
      data: {
        koordinat_lat_sopir: latitude,
        koordinat_long_sopir: longitude,
        waktu_lokasi_sopir: new Date(),
      },
    });
    if (updated.count === 0) {
      response.status(409).json({ error: 'Lokasi hanya dapat diperbarui saat penugasan Anda sedang berjalan.' });
      return;
    }
    response.json({ updated: true });
  } catch (error) {
    next(error);
  }
});

app.post(
  '/api/penugasan/:id/penjemputan/:detailId',
  requireAuth,
  allowRoles('sopir_bentor'),
  uploadCollectionPhoto,
  async (request, response, next) => {
    try {
      await expireOverdueAssignments();
      if (!request.file) {
        response.status(400).json({ error: 'Foto bukti pengambilan wajib dilampirkan.' });
        return;
      }
      await validateUpload(request.file, imageTypes);
      const detail = await prisma.detailPenugasan.findFirst({
        where: {
          id_detail: request.params.detailId,
          id_penugasan: request.params.id,
          penugasan: {
            id_sopir: request.user.id,
            status_tugas: { in: ['Dalam Perjalanan', 'Penjemputan'] },
            batas_waktu: { gt: new Date() },
          },
        },
        include: { log_penjemputan: true, penugasan: { include: { bentor: true } } },
      });
      if (!detail) {
        discardUpload(request);
        response.status(404).json({ error: 'Titik penjemputan tidak ditemukan pada perjalanan Anda.' });
        return;
      }
      if (detail.log_penjemputan) {
        discardUpload(request);
        response.status(409).json({ error: 'Sampah di gedung ini sudah dikonfirmasi.' });
        return;
      }
      const actualBags = validateInteger(request.body.jumlah_kantong_aktual, 'Jumlah kantong aktual', { min: 0, max: 10000 });
      const result = await prisma.$transaction(async (transaction) => {
        const stillActive = await transaction.penugasanPengangkutan.updateMany({
          where: {
            id_penugasan: detail.id_penugasan,
            id_sopir: request.user.id,
            status_tugas: { in: ['Dalam Perjalanan', 'Penjemputan'] },
            batas_waktu: { gt: new Date() },
          },
          data: { status_tugas: detail.penugasan.status_tugas },
        });
        if (stillActive.count === 0) {
          throw Object.assign(new Error('Batas waktu penugasan telah habis. Tugas dilepas agar dapat diambil kembali.'), { status: 409 });
        }
        const collected = await transaction.logPenjemputan.aggregate({
          where: { detail: { id_penugasan: detail.id_penugasan } },
          _sum: { jumlah_kantong_aktual: true },
        });
        if ((collected._sum.jumlah_kantong_aktual || 0) + actualBags > Math.min(detail.penugasan.bentor.kapasitas_maks_kantong, maxBentorCapacity)) {
          throw Object.assign(new Error('Jumlah pengambilan aktual melebihi kapasitas bentor.'), { status: 400 });
        }
        const log = await transaction.logPenjemputan.create({
          data: {
            id_log_jemput: `JMP-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
            id_detail: detail.id_detail,
            jumlah_kantong_aktual: actualBags,
            url_foto_jemput: attachmentUrl(request),
            catatan: String(request.body.catatan || '').trim() || null,
          },
        });
        await transaction.detailPenugasan.update({
          where: { id_detail: detail.id_detail },
          data: { status_singgah: 'Selesai' },
        });
        await transaction.laporanSampah.update({
          where: { id_laporan: detail.id_laporan },
          data: { status_laporan: 'Dijemput' },
        });
        const remainingStops = await transaction.detailPenugasan.count({
          where: { id_penugasan: detail.id_penugasan, status_singgah: 'Menunggu' },
        });
        await transaction.penugasanPengangkutan.update({
          where: { id_penugasan: detail.id_penugasan },
          data: { status_tugas: remainingStops === 0 ? 'Menuju Pembuangan' : 'Penjemputan' },
        });
        return log;
      }, { maxWait: 10000, timeout: 20000 });
      response.status(201).json({ collection: result });
    } catch (error) {
      discardUpload(request);
      next(error);
    }
  },
);

app.post(
  '/api/penugasan/:id/bukti',
  requireAuth,
  allowRoles('sopir_bentor'),
  uploadDisposalPhoto,
  async (request, response, next) => {
    try {
      await expireOverdueAssignments();
      if (!request.file) {
        response.status(400).json({ error: 'Foto bukti pembuangan wajib dilampirkan.' });
        return;
      }
      await validateUpload(request.file, imageTypes);
      const task = await prisma.penugasanPengangkutan.findFirst({
        where: {
          id_penugasan: request.params.id,
          id_sopir: request.user.id,
          batas_waktu: { gt: new Date() },
        },
        include: { detail_penugasan: { include: { log_penjemputan: true } }, bentor: true },
      });
      if (!task) {
        discardUpload(request);
        response.status(404).json({ error: 'Penugasan tidak ditemukan.' });
        return;
      }
      if (task.status_tugas === 'Menunggu Verifikasi' || task.status_tugas === 'Terverifikasi') {
        discardUpload(request);
        response.status(409).json({ error: 'Penugasan ini sudah diselesaikan.' });
        return;
      }
      if (task.status_tugas !== 'Menuju Pembuangan') {
        discardUpload(request);
        response.status(409).json({ error: 'Selesaikan semua penjemputan sebelum mengirim bukti pembuangan.' });
        return;
      }
      if (task.detail_penugasan.some((detail) => !detail.log_penjemputan)) {
        discardUpload(request);
        response.status(409).json({ error: 'Konfirmasi pengambilan di semua gedung terlebih dahulu.' });
        return;
      }
      const latitude = Number(request.body.latitude);
      const longitude = Number(request.body.longitude);
      if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
        discardUpload(request);
        response.status(400).json({ error: 'Lokasi GPS tidak valid. Izinkan akses lokasi lalu coba lagi.' });
        return;
      }
      const hasOfficialDisposal = Number.isFinite(disposalLatitude)
        && Number.isFinite(disposalLongitude)
        && disposalLatitude >= -90
        && disposalLatitude <= 90
        && disposalLongitude >= -180
        && disposalLongitude <= 180
        && Number.isFinite(disposalRadiusMeters)
        && disposalRadiusMeters > 0;
      if (!hasOfficialDisposal) {
        discardUpload(request);
        response.status(503).json({ error: 'Koordinat resmi PPST UNAND belum dikonfigurasi. Hubungi administrator SIPES.' });
        return;
      }
      const distanceFromDisposal = distanceMeters(
        { latitude, longitude },
        { latitude: disposalLatitude, longitude: disposalLongitude },
      );
      if (distanceFromDisposal > disposalRadiusMeters) {
        discardUpload(request);
        response.status(400).json({ error: `Anda masih ${Math.round(distanceFromDisposal)} meter dari PPST UNAND. Selesaikan penugasan hanya dalam radius ${disposalRadiusMeters} meter.` });
        return;
      }
      const actualBags = validateInteger(request.body.jumlah_kantong, 'Jumlah kantong aktual', { min: 0, max: 10000 });
      const collectedBags = task.detail_penugasan.reduce(
        (total, detail) => total + (detail.log_penjemputan?.jumlah_kantong_aktual || 0),
        0,
      );
      if (actualBags > collectedBags || actualBags > Math.min(task.bentor.kapasitas_maks_kantong, maxBentorCapacity)) {
        discardUpload(request);
        response.status(400).json({ error: 'Jumlah kantong yang dibuang tidak boleh melebihi jumlah yang dijemput atau kapasitas bentor.' });
        return;
      }
      const result = await prisma.$transaction(async (transaction) => {
        const stillActive = await transaction.penugasanPengangkutan.updateMany({
          where: {
            id_penugasan: task.id_penugasan,
            id_sopir: request.user.id,
            status_tugas: 'Menuju Pembuangan',
            batas_waktu: { gt: new Date() },
          },
          data: { status_tugas: 'Menunggu Verifikasi' },
        });
        if (stillActive.count === 0) {
          throw Object.assign(new Error('Batas waktu penugasan telah habis. Tugas dilepas agar dapat diambil kembali.'), { status: 409 });
        }
        const disposal = await transaction.logPembuanganAkhir.create({
          data: {
            id_log_buang: `DIS-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
            id_penugasan: task.id_penugasan,
            waktu_buang: new Date(),
            nama_lokasi_tpa: disposalName,
            koordinat_lat_tpa: latitude,
            koordinat_long_tpa: longitude,
            jumlah_kantong_dibuang: actualBags,
            url_foto_bukti_tpa: attachmentUrl(request),
          },
        });
        await transaction.armadaBentor.update({
          where: { id_bentor: task.id_bentor },
          data: { status_operasional: 'tersedia' },
        });
        return disposal;
      }, { maxWait: 10000, timeout: 20000 });
      await generateAutomaticAssignments();
      response.status(201).json({ disposal: result });
    } catch (error) {
      if (error.status === 409) discardUpload(request);
      next(error);
    }
  },
);

app.patch('/api/pembuangan/:id/verifikasi', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const status = String(request.body?.status || '');
    if (!['Terverifikasi', 'Ditolak'].includes(status)) {
      response.status(400).json({ error: 'Status verifikasi tidak valid.' });
      return;
    }
    const disposal = await prisma.logPembuanganAkhir.findUnique({ where: { id_log_buang: request.params.id } });
    if (!disposal) {
      response.status(404).json({ error: 'Bukti pembuangan tidak ditemukan.' });
      return;
    }
    const updated = await prisma.$transaction(async (transaction) => {
      const verified = await transaction.logPembuanganAkhir.update({
        where: { id_log_buang: disposal.id_log_buang },
        data: {
          status_verifikasi: status,
          id_admin_verifikator: request.user.id,
          catatan_verifikasi: String(request.body?.catatan || '').trim() || null,
        },
      });
      if (status === 'Terverifikasi') {
        await transaction.penugasanPengangkutan.update({
          where: { id_penugasan: disposal.id_penugasan },
          data: { status_tugas: 'Terverifikasi' },
        });
        await transaction.laporanSampah.updateMany({
          where: { detail_penugasan: { some: { id_penugasan: disposal.id_penugasan } } },
          data: { status_laporan: 'Selesai' },
        });
      }
      return verified;
    });
    response.json({ disposal: updated });
  } catch (error) {
    next(error);
  }
});

app.get('/api/armada', requireAuth, allowRoles('admin'), async (_request, response, next) => {
  try {
    await expireOverdueAssignments();
    const vehicles = await prisma.armadaBentor.findMany({
      include: {
        pemilik: { select: { id_pengguna: true, nama_lengkap: true, username: true } },
        penugasan: {
          where: { status_tugas: { in: unavailableFleetAssignmentStatuses } },
          include: { sopir: { select: { nama_lengkap: true } } },
        },
      },
      orderBy: { plat_nomor: 'asc' },
    });
    response.json({ vehicles });
  } catch (error) {
    next(error);
  }
});

app.post('/api/armada', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const vehicle = parseVehicleDetails(request.body);
    const ownerId = String(request.body?.id_pemilik || '').trim() || null;
    const status = String(request.body?.status_operasional || 'tersedia');
    if (!['tersedia', 'perbaikan'].includes(status)) {
      response.status(400).json({ error: 'Status armada harus tersedia atau perbaikan.' });
      return;
    }
    if (ownerId) {
      const owner = await prisma.pengguna.findUnique({ where: { id_pengguna: ownerId } });
      if (!owner || owner.peran !== 'sopir_bentor' || owner.status_akun === 'dihapus') {
        response.status(400).json({ error: 'Pemilik armada harus berupa akun sopir bentor yang masih tersedia.' });
        return;
      }
    }
    const created = await prisma.armadaBentor.create({
      data: {
        id_bentor: `BTR-${crypto.randomBytes(3).toString('hex')}`,
        id_pemilik: ownerId,
        ...vehicle,
        status_operasional: status,
      },
      include: { pemilik: { select: { id_pengguna: true, nama_lengkap: true, username: true } } },
    });
    response.status(201).json({ vehicle: created });
  } catch (error) {
    next(error);
  }
});

app.patch('/api/armada/:id', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const vehicle = await prisma.armadaBentor.findUnique({ where: { id_bentor: request.params.id } });
    if (!vehicle) {
      response.status(404).json({ error: 'Armada tidak ditemukan.' });
      return;
    }
    const activeAssignments = await prisma.penugasanPengangkutan.count({
      where: { id_bentor: vehicle.id_bentor, status_tugas: { in: unavailableFleetAssignmentStatuses } },
    });
    if (activeAssignments) {
      response.status(409).json({ error: 'Armada tidak dapat diubah selama masih digunakan dalam penugasan aktif.' });
      return;
    }
    const details = parseVehicleDetails(request.body);
    const ownerId = String(request.body?.id_pemilik || '').trim() || null;
    const status = String(request.body?.status_operasional || '');
    if (!['tersedia', 'perbaikan'].includes(status)) {
      response.status(400).json({ error: 'Status armada harus tersedia atau perbaikan.' });
      return;
    }
    if (ownerId) {
      const owner = await prisma.pengguna.findUnique({ where: { id_pengguna: ownerId } });
      if (!owner || owner.peran !== 'sopir_bentor' || owner.status_akun === 'dihapus') {
        response.status(400).json({ error: 'Pemilik armada harus berupa akun sopir bentor yang masih tersedia.' });
        return;
      }
    }
    const updated = await prisma.armadaBentor.update({
      where: { id_bentor: vehicle.id_bentor },
      data: { ...details, id_pemilik: ownerId, status_operasional: status },
      include: { pemilik: { select: { id_pengguna: true, nama_lengkap: true, username: true } } },
    });
    response.json({ vehicle: updated });
  } catch (error) {
    next(error);
  }
});

app.delete('/api/armada/:id', requireAuth, allowRoles('admin'), async (request, response, next) => {
  try {
    const vehicle = await prisma.armadaBentor.findUnique({ where: { id_bentor: request.params.id } });
    if (!vehicle) {
      response.status(404).json({ error: 'Armada tidak ditemukan.' });
      return;
    }
    const activeAssignments = await prisma.penugasanPengangkutan.count({
      where: { id_bentor: vehicle.id_bentor, status_tugas: { in: unavailableFleetAssignmentStatuses } },
    });
    if (activeAssignments) {
      response.status(409).json({ error: 'Armada tidak dapat dihapus selama masih digunakan dalam penugasan aktif.' });
      return;
    }
    const assignmentHistory = await prisma.penugasanPengangkutan.count({ where: { id_bentor: vehicle.id_bentor } });
    if (assignmentHistory) {
      await prisma.armadaBentor.update({
        where: { id_bentor: vehicle.id_bentor },
        data: { status_operasional: 'dihapus' },
      });
      response.json({ message: 'Armada dinonaktifkan agar riwayat penugasannya tetap tersimpan.' });
      return;
    }
    await prisma.armadaBentor.delete({ where: { id_bentor: vehicle.id_bentor } });
    response.json({ message: 'Armada berhasil dihapus.' });
  } catch (error) {
    next(error);
  }
});

app.get('/api/riwayat', requireAuth, async (request, response, next) => {
  try {
    const where = request.user.role === 'sopir_bentor'
      ? { penugasan: { id_sopir: request.user.id } }
      : request.user.role === 'petugas_gedung'
        ? { penugasan: { detail_penugasan: { some: { laporan: { id_petugas: request.user.id } } } } }
        : {};
    const disposals = await prisma.logPembuanganAkhir.findMany({
      where,
      include: { penugasan: { include: { sopir: { select: { nama_lengkap: true } }, bentor: true, detail_penugasan: { include: { laporan: { include: { gedung: true } } } } } } },
      orderBy: { waktu_buang: 'desc' },
    });
    response.json({ disposals });
  } catch (error) {
    next(error);
  }
});

app.use((error, request, response, _next) => {
  discardUpload(request);
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    response.status(status).json({ error: status === 413 ? 'Ukuran file maksimal 8 MB.' : 'File tidak dapat diproses.' });
    return;
  }
  if (error.message?.startsWith('Format file') || error.message?.startsWith('Bukti foto') || error.message?.startsWith('Foto profil')) {
    response.status(400).json({ error: error.message });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
    response.status(404).json({ error: 'Data yang diminta tidak ditemukan.' });
    return;
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    response.status(409).json({ error: 'Data sudah diproses oleh permintaan lain. Muat ulang lalu coba kembali.' });
    return;
  }
  if (error.status && error.status < 500) {
    response.status(error.status).json({ error: error.message });
    return;
  }
  console.error('API request failed:', error);
  response.status(500).json({ error: 'Terjadi kesalahan pada server. Silakan coba kembali.' });
});

const server = app.listen(port, () => {
  console.log(`SIPES UNAND API berjalan di port ${port}`);
  expireOverdueAssignments().then(() => generateAutomaticAssignments()).catch((error) => {
    console.error('Gagal memproses penugasan saat backend dimulai:', error);
  });
});

const assignmentExpirationInterval = setInterval(() => {
  expireOverdueAssignments().catch((error) => {
    console.error('Gagal memproses batas waktu penugasan:', error);
  });
}, 15000);
assignmentExpirationInterval.unref();

async function shutdown() {
  clearInterval(assignmentExpirationInterval);
  server.close();
  await prisma.$disconnect();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
