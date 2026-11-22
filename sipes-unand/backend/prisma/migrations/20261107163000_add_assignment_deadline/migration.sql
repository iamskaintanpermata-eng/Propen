ALTER TABLE "PENUGASAN_PENGANGKUTAN"
ADD COLUMN "waktu_diambil" TIMESTAMP(3),
ADD COLUMN "batas_waktu" TIMESTAMP(3);

UPDATE "PENUGASAN_PENGANGKUTAN"
SET
  "waktu_diambil" = CURRENT_TIMESTAMP,
  "batas_waktu" = CURRENT_TIMESTAMP + INTERVAL '2 hours'
WHERE "id_sopir" IS NOT NULL
  AND "status_tugas" IN ('Diambil Sopir', 'Dalam Perjalanan', 'Penjemputan', 'Menuju Pembuangan');
