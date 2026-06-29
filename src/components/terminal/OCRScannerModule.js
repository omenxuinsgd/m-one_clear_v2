"use client";
import React, { useRef, useState, useEffect } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { 
  Folder, 
  Scan, 
  X, 
  FileText, 
  RefreshCw, 
  BookOpen,
  Table as TableIcon,
  Camera,
  Play,
  Square,
  ImageIcon,
  Terminal as TerminalIcon,
  Activity,
  Trash2, CameraIcon
} from 'lucide-react';

/**
 * OCRScannerModule (Browser Camera + Polygon Edge Detection)
 * Diperbarui: Menambahkan Terminal Log sesuai referensi PassportScannerModule.
 */
const App = ({ data, setLogs: setGlobalLogs }) => {
  const [inputMode, setInputMode] = useState('camera'); // 'camera' atau 'file'
  const [isProcessing, setIsProcessing] = useState(false);
  const [extractedData, setExtractedData] = useState(null);
  const [subTab, setSubTab] = useState('text');
  const [isCameraActive, setIsCameraActive] = useState(false);
  const [hasFileBuffer, setHasFileBuffer] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  // const [logs, setLogs] = useState([`[SYSTEM] Passport Intelligence v1.7 Online.`]);

  // State Log Lokal (Sesuai Referensi)
  const [logs, setLogs] = useState([`[SYSTEM] OCR Intelligence v2.1 Online.`]);

  const [toast, setToast] = useState({ show: false, message: "", type: "success" });

  // --- SINKRONISASI STATE DUAL SENSOR KAMERA ---
  const [cameraSource, setCameraSource] = useState('czur'); // 'czur' | 'webcam'
  const [connStatus, setConnStatus] = useState({ cmd: false, mc: false }); // Sinkronisasi lisensi status

  // =========================================================================
  // BAGIAN 1: TAMBAHKAN STATE & REFS BERIKUT UNTUK PIPELINE LIVE CORNER DETECT & STAGING
  // =========================================================================
  const [isCaptured, setIsCaptured] = useState(false); // TRUE jika live stream dikunci untuk di-adjust
  const [capturedFrameData, setCapturedFrameData] = useState(null); // Menyimpan snapshot base64/blob statis
  const [isDetecting, setIsDetecting] = useState(false); // Flag pengunci balikan API corner detection

  
  // --- REFS PIPELINE WEBSOCKET NETWORK CZUR SDK ---
  const wsCmd = useRef(null);
  const wsMc = useRef(null);
  const lastFrameRef = useRef(null);
  const isAutoInitializing = useRef(false); // Ref pencegah loop handshake lisensi

  // Ambil lisensi dari environment variable Next.js
  const SDK_LICENSE = process.env.NEXT_PUBLIC_DOCUMENT_LICENSE || "";

  // Refs untuk Camera & Canvas logic
  const videoRef = useRef(null);
  const canvasRef = useRef(null);
  const resultCanvasRef = useRef(null);
  const fileInputRef = useRef(null);
  // FIX PERFORMA: Penampung objek citra siap pakai di memori untuk CZUR stream
  const cachedImgRef = useRef(null);
  
  // State untuk Polygon (Draggable Points)
  const [polygon, setPolygon] = useState(null);
  const draggingPointIndex = useRef(-1);
  const dragOffset = useRef({ x: 0, y: 0 });
  // Di bagian REFS, tambahkan:
  const isCapturedRef = useRef(false);
  // Di bagian REFS, tambahkan:
  const lastDetectedPolygonRef = useRef(null); // Menyimpan polygon hasil deteksi AI terakhir

  const BASE_URL = "http://localhost:5160";

  const showToast = (message, type = "success") => {
    const cleanMsg = message ? message.replace(/\0/g, '').trim() : "Sistem Sibuk";
    setToast({ show: true, message: cleanMsg, type });
    setTimeout(() => setToast({ show: false, message: "", type: "success" }), 5000);
  };

  // Helper untuk menambahkan log
  const addModuleLog = (msg, type = "info") => {
    const timestamp = new Date().toLocaleTimeString();
    const prefix = type === "error" ? "[ERROR]" : type === "success" ? "[SUCCESS]" : "[INFO]";
    const newLog = `${prefix} ${msg} (${timestamp})`;
    setLogs(prev => [newLog, ...prev].slice(0, 50));
    
    // Sinkronisasi ke sidebar global jika prop tersedia
    if (setGlobalLogs) {
      setGlobalLogs(prev => [newLog, ...prev]);
    }
  };

  // Tambahkan useEffect untuk sinkronisasi
useEffect(() => {
  isCapturedRef.current = isCaptured;
  
  // ✅ Jika captured, hentikan semua stream
  if (isCaptured) {
    console.log("[CAPTURE] Mode capture aktif - Menghentikan semua stream...");
    // Corner detection akan berhenti otomatis via useEffect
  }
}, [isCaptured]);

  // --- SINKRONISASI LOG KE SIDEBAR ---
    useEffect(() => {
      window.dispatchEvent(new CustomEvent('scanner:logs-sync', { detail: logs }));
    }, [logs]);

    // =========================================================================
  // FIX MUTLAK: Pencegahan Double-Connect Akibat StrictMode & Race Condition
  // =========================================================================
  useEffect(() => {
    // Amankan agar inisialisasi hanya berjalan sekali murni
    if (inputMode === 'camera') {
      if (!wsCmd.current && !wsMc.current) {
        console.log("[DEBUG WS] Memulai siklus koneksi tunggal aman...");
        checkApiStatus();
      }
    }
    
    return () => {
      // Pembersihan total untuk mencegah penumpukan soket hantu di memori browser
      if (wsCmd.current) {
        console.log("[DEBUG WS] Membersihkan saluran CMD...");
        wsCmd.current.close();
        wsCmd.current = null;
      }
      if (wsMc.current) {
        console.log("[DEBUG WS] Membersihkan saluran MC...");
        wsMc.current.close();
        wsMc.current = null;
      }
      isAutoInitializing.current = false;
    };
  }, [inputMode]);

  // =========================================================================
// BAGIAN 2: SINKRONISASI POLLING INTERVAL LIVE CORNER DETECTION (700ms)
// =========================================================================
useEffect(() => {
  let intervalId;
  let localDetecting = false;

  if (isCameraActive && !isCaptured && inputMode === 'camera') {
    console.log("[DEBUG CORNER] Thread Polling AI diaktifkan (Interval: 700ms).");
    
    intervalId = setInterval(async () => {
      if (!lastFrameRef.current) return;
      if (isDetecting || localDetecting) return;

      localDetecting = true;
      setIsDetecting(true);

      const img = new Image();
      img.onload = () => {
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = 224; 
        tempCanvas.height = 224;
        const ctx = tempCanvas.getContext('2d');
        ctx.drawImage(img, 0, 0, 224, 224);

        tempCanvas.toBlob(async (blob) => {
          if (!blob) { 
            localDetecting = false;
            setIsDetecting(false); 
            return; 
          }
          
          const formData = new FormData();
          formData.append('image', blob, 'frame.jpg');

          try {
            const res = await fetch('http://localhost:5000/api/predict-corner', {
              method: 'POST',
              body: formData
            });
            
            if (!res.ok) {
              localDetecting = false;
              setIsDetecting(false);
              return;
            }

            const resData = await res.json();
            
            // ✅ INI LOKASI YANG DIMAKSUD - TAMBAHKAN lastDetectedPolygonRef
            if (resData.status === 'success' && resData.corners) {
              const origW = resData.original_size.width;
              const origH = resData.original_size.height;
              
              if (draggingPointIndex.current === -1) {
                const mappedPoints = [
                  { x: (resData.corners.top_left[0] / origW) * 800, y: (resData.corners.top_left[1] / origH) * 600 },
                  { x: (resData.corners.top_right[0] / origW) * 800, y: (resData.corners.top_right[1] / origH) * 600 },
                  { x: (resData.corners.bottom_right[0] / origW) * 800, y: (resData.corners.bottom_right[1] / origH) * 600 },
                  { x: (resData.corners.bottom_left[0] / origW) * 800, y: (resData.corners.bottom_left[1] / origH) * 600 }
                ];
                
                // ✅ TAMBAHKAN INI: SIMPAN KE REF
                lastDetectedPolygonRef.current = mappedPoints;
                setPolygon(mappedPoints);
                console.log("[DEBUG CORNER SUCCESS] Matriks Polygon Terpeta Berhasil.");
              }
            }
          } catch (err) {
            console.error("[DEBUG CORNER CRITICAL ERROR] Sambungan ke Flask API gagal:", err);
          } finally {
            localDetecting = false;
            setIsDetecting(false);
          }
        }, 'image/jpeg', 0.85);
      };
      img.src = lastFrameRef.current;
    }, 700);
  }
  return () => { 
    if (intervalId) {
      clearInterval(intervalId); 
    }
  };
}, [isCameraActive, isCaptured, inputMode]);

  const triggerCaptureStage = () => {
  if (!isCameraActive || !lastFrameRef.current) return;
  
  // AMBIL SNAPSHOT TERAKHIR DARI STREAM
  const snapshot = lastFrameRef.current;
  setCapturedFrameData(snapshot);
  setIsCaptured(true);
  
  // ✅ GUNAKAN POLYGON DARI REF (HASIL DETEKSI AI TERAKHIR)
  let capturedPolygon = lastDetectedPolygonRef.current;
  
  // ✅ JIKA TIDAK ADA HASIL DETEKSI, GUNAKAN POLYGON DARI STATE
  if (!capturedPolygon) {
    capturedPolygon = polygon;
  }
  
  // ✅ JIKA MASIH NULL, GUNAKAN POLYGON DEFAULT
  if (!capturedPolygon) {
    capturedPolygon = [
      { x: 150, y: 120 },
      { x: 650, y: 120 },
      { x: 650, y: 480 },
      { x: 150, y: 480 }
    ];
  }
  
  // ✅ SET POLYGON KE HASIL DETEKSI TERAKHIR
  setPolygon(capturedPolygon);
  
  addModuleLog("📸 Frame terkunci! Polygon dari deteksi corner AI digunakan. Geser titik KUNING untuk menyesuaikan.", "success");
  showToast("🔒 Frame Terkunci - Adjust Corner Sekarang", "success");
};

  const renderFrameToCanvas = (imgSrc) => {
  if (!canvasRef.current) return;
  const canvas = canvasRef.current;
  const ctx = canvas.getContext('2d');
  const img = new Image();
  
  img.onload = () => {
    canvas.width = 800; 
    canvas.height = 600;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

    // ✅ GAYA KHUSUS CAPTURED: KUNING + GLOW + NOMOR
    if (polygon) {
      // GARIS PUTUS-PUTUS KUNING DENGAN GLOW
      ctx.strokeStyle = "#FFD700";
      ctx.lineWidth = 4;
      ctx.setLineDash([8, 8]);
      ctx.shadowColor = "#FFD700";
      ctx.shadowBlur = 20;
      ctx.beginPath();
      ctx.moveTo(polygon[0].x, polygon[0].y);
      polygon.forEach(p => ctx.lineTo(p.x, p.y));
      ctx.closePath(); 
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.shadowBlur = 0;
      
      // TITIK KUNING DENGAN GLOW + NOMOR
      polygon.forEach((p, i) => {
        ctx.shadowColor = "#FFD700";
        ctx.shadowBlur = 30;
        ctx.fillStyle = "#FFD700";
        ctx.beginPath();
        ctx.arc(p.x, p.y, 12, 0, Math.PI * 2);
        ctx.fill();
        ctx.shadowBlur = 0;
        
        // NOMOR TITIK DI TENGAH
        ctx.fillStyle = "#000000";
        ctx.font = "bold 14px monospace";
        ctx.textAlign = "center";
        ctx.textBaseline = "middle";
        ctx.fillText(i + 1, p.x, p.y + 1);
      });
    }
  };
  img.src = imgSrc;
};

  // =========================================================================
  // BAGIAN 4: MONITOR RE-RENDER UNTUK FASE ADJUSTMENT MANUSIA (CAPTURED STATE)
  // Memastikan garis siber ikut bergerak mulus saat handle merah ditarik mouse
  // =========================================================================
  useEffect(() => {
    if (isCaptured && capturedFrameData) {
      renderFrameToCanvas(capturedFrameData);
    }
  }, [polygon, isCaptured, capturedFrameData]);

  // =========================================================================
  // TAMBAHAN DEBUGGING LAYER: Penerjemah Kode Eror (Error Code Interpreter) CZUR
  // =========================================================================
  const handleCmdMessage = (data) => {
    console.log(`[DEBUG INTERPRETER] ID Perintah: ${data.id} | Kode Eror: ${data.error}`);
    
    if (data.error === 8) {
      addModuleLog(`[CZUR SDK WARNING] Perangkat keras CZUR terdeteksi OFFLINE atau tidak merespons (Err: 8). Pastikan kabel USB terpasang!`, "error");
      showToast("CZUR Offline / Lampu Mati", "error");
      return;
    }
    
    switch (data.id) {
      case 2: // Tanggapan Jabat Tangan Lisensi
        if (data.error === 0) {
          addModuleLog("Otorisasi lisensi CZUR SDK disetujui oleh server lokal.", "success");
        } else {
          addModuleLog(`Otorisasi lisensi ditolak! Kode Kesalahan: ${data.error}`, "error");
        }
        break;
      case 10: // Tanggapan Perintah Buka Kamera (id: 9)
        if (data.error === 0) {
          addModuleLog("Lensa kamera CZUR berhasil dibuka. Aliran biner MC aktif.", "success");
        }
        break;
      case 12: // Tanggapan Perintah Tutup Kamera (id: 11)
        if (data.error === 0) {
          addModuleLog("Lensa kamera CZUR berhasil ditutup secara aman.", "info");
        }
        break;
      default:
        break;
    }
  };

  // =========================================================================
  // FIX MUTLAK & TELITI: OTO-INITIALIZE SERVER LOCAL & HANDSHAKE LICENSE CZUR SDK
  // MENANGANI LIVE PREVIEW BINER SEHINGGA LANGSUNG DILUKIS KE CANVAS UTAMA
  // =========================================================================
  const checkApiStatus = async () => {
    if (wsCmd.current?.readyState === WebSocket.OPEN && wsMc.current?.readyState === WebSocket.OPEN) {
      console.log("[DEBUG WS] Pipa komunikasi sudah terbuka penuh. Bypass inisialisasi.");
      return;
    }
    
    addModuleLog("Memeriksa status endpoint API Document CZUR SDK...", "info");
    const ports = { cmd: 25014, mc: 9999 };

    Object.entries(ports).forEach(([type, port]) => {
      const url = `ws://127.0.0.1:${port}/`;
      console.log(`[DEBUG WS] Mencoba jabat tangan ke -> ${url}`);
      const testWs = new WebSocket(url);

      testWs.onopen = () => {
        console.log(`[DEBUG WS] Berhasil terhubung ke port ${port} (${type.toUpperCase()})`);
        
        setConnStatus(prev => ({ ...prev, [type]: true }));
        showToast(`Server CZUR ${type.toUpperCase()} Terhubung`, "success");
        addModuleLog(`Status API CZUR ${type.toUpperCase()}: Terhubung otomatis.`, "success");

        if (type === 'cmd') {
          wsCmd.current = testWs; // Ikat langsung ke reference utama agar siap pakai
          
          // Kirim lisensi hanya jika status jabat tangan belum pernah terkunci
          if (!isAutoInitializing.current) {
            isAutoInitializing.current = true;
            addModuleLog("Membangun jaringan Socket CMD. Mengirimkan kode lisensi ke modul lokal...", "info");
            
            setTimeout(() => {
              if (wsCmd.current && wsCmd.current.readyState === WebSocket.OPEN) {
                console.log("[DEBUG WS TX] Mengirim token lisensi SDK...");
                wsCmd.current.send(JSON.stringify({ id: 1, license: SDK_LICENSE }));
              } else {
                console.log("[DEBUG WS TX] Gagal kirim lisensi: Soket keburu tertutup.");
              }
            }, 400); // Beri jeda waktu yang aman bagi sirkuit soket
          }

          testWs.onmessage = (e) => {
            console.log(`[CZUR DEBUG RAW CMD]`, e.data);
            try { 
              const parsedData = JSON.parse(e.data);
              addModuleLog(`[RAW_WS_CMD] Received ID: ${parsedData.id} | Err: ${parsedData.error}`, "info");
              
              // Alihkan evaluasi paket ke interpreter pembantu
              handleCmdMessage(parsedData); 

              // Pemrosesan gambar jepretan sukses (Shutter handler)
              if ((parsedData.id === 13 || parsedData.id === 301) && parsedData.error === 0) {
                addModuleLog("Citra Berhasil Diambil dari CZUR Hardware via String Payload.", "success");
                if (lastFrameRef.current) {
                  const img = new Image();
                  img.onload = () => {
                    if (canvasRef.current) {
                      const ctx = canvasRef.current.getContext('2d');
                      canvasRef.current.width = 800;
                      canvasRef.current.height = 600;
                      ctx.drawImage(img, 0, 0, 800, 600);
                    }
                  };
                  img.src = lastFrameRef.current;
                }
              }
            } catch (err) { 
              console.error("[DEBUG PARSING ERROR]", err);
            }
          };
          
          testWs.onerror = (err) => {
            console.error("[CZUR WS CMD ERROR OBJECT]", err);
            setConnStatus(prev => ({ ...prev, cmd: false }));
          };
          
          testWs.onclose = () => {
            console.log("[DEBUG WS] Saluran CMD ditutup oleh server lokal.");
            setConnStatus(prev => ({ ...prev, cmd: false }));
          };

        } else {
  // =========================================================================
  // FIX MUTLAK & TELITI: PORT MC (9999) - DUAL STREAMING SINKRON KE DUA PREVIEW
  // MENYELESAIKAN MASALAH CANVAS UTAMA BLANK SAAT MENGGUNAKAN CZUR
  // =========================================================================
  wsMc.current = testWs;
  
  testWs.onmessage = (e) => {
  if (cameraSource === 'czur') {
    const imageUrl = 'data:image/jpeg;base64,' + e.data;
    lastFrameRef.current = imageUrl;
    
    // ✅ SELALU KIRIM PREVIEW KE SIDEBAR (tetap jalan)
    window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: imageUrl }));

    // ✅ GUNAKAN REF UNTUK CEK CAPTURED (bukan state)
    if (isCapturedRef.current) {
      // JANGAN RENDER KE CANVAS SAMA SEKALI
      return;
    }

    // ✅ LUKIS KE CANVAS HANYA JIKA TIDAK CAPTURED
    if (canvasRef.current) {
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');
      
      const img = new Image();
      img.onload = () => {
        canvas.width = 800;
        canvas.height = 600;
        ctx.clearRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);

        if (polygon) {
          ctx.strokeStyle = "#00ffff";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(polygon[0].x, polygon[0].y);
          polygon.forEach(p => ctx.lineTo(p.x, p.y));
          ctx.closePath();
          ctx.stroke();
          
          polygon.forEach(p => {
            ctx.fillStyle = "#ff0000";
            ctx.beginPath();
            ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
            ctx.fill();
          });
        }
      };
      img.src = imageUrl;
      cachedImgRef.current = img;
    }
  }
};
  
  testWs.onerror = (err) => {
    console.error("[CZUR WS MC ERROR OBJECT]", err);
    setConnStatus(prev => ({ ...prev, mc: false }));
  };
  
  testWs.onclose = () => {
    console.log("[DEBUG WS] Saluran MC ditutup oleh server lokal.");
    setConnStatus(prev => ({ ...prev, mc: false }));
    cachedImgRef.current = null;
  };
}
      }

      testWs.onerror = () => {
        addModuleLog(`Status API CZUR ${type.toUpperCase()}: TIDAK AKTIF. Pastikan sirkuit CZUR Flask Server menyala.`, "error");
        setConnStatus(prev => ({ ...prev, [type]: false }));
      };
    });
  };

  const processCapturedCzurFrame = () => {
    if (lastFrameRef.current) { //[cite: 30]
      const img = new Image();
      img.onload = () => {
        if (canvasRef.current) {
          const ctx = canvasRef.current.getContext('2d');
          canvasRef.current.width = 800;
          canvasRef.current.height = 600;
          ctx.drawImage(img, 0, 0, 800, 600); //
        }
      };
      img.src = lastFrameRef.current; //[cite: 30]
    }
  };

  // --- LOGIKA KAMERA ---
  // const startCamera = async () => {
  //   try {
  //     addModuleLog("Memulai inisialisasi kamera...");
  //     const stream = await navigator.mediaDevices.getUserMedia({
  //       video: { width: { ideal: 3264 }, height: { ideal: 2448 } }
  //     });
  //     if (videoRef.current) {
  //       videoRef.current.srcObject = stream;
  //       setIsCameraActive(true);
  //       showToast("Kamera Berhasil Diaktifkan", "success");
  //       addModuleLog("Kamera berhasil diaktifkan.", "success");
  //     }
  //   } catch (err) {
  //     showToast("Akses Kamera Ditolak", "error");
  //     addModuleLog(`Akses kamera ditolak: ${err.message}`, "error");
  //   }
  // };

  // const stopCamera = () => {
  //   if (videoRef.current && videoRef.current.srcObject) {
  //     videoRef.current.srcObject.getTracks().forEach(track => track.stop());
  //     videoRef.current.srcObject = null;
  //     setIsCameraActive(false);
  //     showToast("Kamera Dimatikan", "info");
  //     addModuleLog("Aliran kamera dihentikan.");
  //     window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: null }));
  //   }
  // };

  const startCamera = async () => {
  if (cameraSource === 'webcam') {
    try {
      addModuleLog("Memulai inisialisasi browser webcam standar...");
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 3264 }, height: { ideal: 2448 } }
      });
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        setIsCameraActive(true);
        
        // ✅ SET POLYGON DEFAULT SAAT KAMERA PERTAMA KALI AKTIF
        if (!polygon && !lastDetectedPolygonRef.current) {
          const defaultPolygon = [
            { x: 150, y: 120 },
            { x: 650, y: 120 },
            { x: 650, y: 480 },
            { x: 150, y: 480 }
          ];
          setPolygon(defaultPolygon);
          lastDetectedPolygonRef.current = defaultPolygon;
        }
        
        showToast("Kamera Webcam Aktif", "success");
        addModuleLog("Kamera Webcam berhasil diaktifkan.", "success");
      }
    } catch (err) {
      showToast("Akses Kamera Ditolak", "error");
      addModuleLog(`Akses webcam ditolak: ${err.message}`, "error");
    }
  } else {
    // MODE HARDWARE CZUR
    if (wsCmd.current && wsCmd.current.readyState === WebSocket.OPEN) {
      addModuleLog("Mengirim sinyal aktivasi kamera ke SDK CZUR...", "info");
      wsCmd.current.send(JSON.stringify({ id: 9, index: 0 }));
      setIsCameraActive(true);
      
      // ✅ SET POLYGON DEFAULT SAAT KAMERA PERTAMA KALI AKTIF
      if (!polygon && !lastDetectedPolygonRef.current) {
        const defaultPolygon = [
          { x: 150, y: 120 },
          { x: 650, y: 120 },
          { x: 650, y: 480 },
          { x: 150, y: 480 }
        ];
        setPolygon(defaultPolygon);
        lastDetectedPolygonRef.current = defaultPolygon;
      }
      
      showToast("Kamera CZUR Aktif", "success");
    } else {
      showToast("Layanan CZUR SDK Offline", "error");
      addModuleLog("Gagal: Komunikasi saluran perintah utama belum terhubung! Re-initializing...", "error");
      checkApiStatus();
    }
  }
};

  const stopCamera = () => {
    if (cameraSource === 'webcam') { //[cite: 30]
      if (videoRef.current && videoRef.current.srcObject) { //[cite: 29]
        videoRef.current.srcObject.getTracks().forEach(track => track.stop()); //[cite: 29]
        videoRef.current.srcObject = null; //[cite: 29]
      }
    } else {
      if (wsCmd.current && wsCmd.current.readyState === WebSocket.OPEN) { //[cite: 30]
        wsCmd.current.send(JSON.stringify({ id: 11, index: 0 })); // Close Czur Cam[cite: 30]
      }
    }
    setIsCameraActive(false); //[cite: 29]
    showToast("Aliran Sensor Dimatikan", "info");
    addModuleLog("Aliran kamera dihentikan."); //[cite: 29]
    window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: null })); //[cite: 29]
  };


  // --- IMAGE FILTERS ---
  const sharpen = (ctx, w, h) => {
    const imageData = ctx.getImageData(0, 0, w, h);
    const data = imageData.data;
    const kernel = [0, -1, 0, -1, 5, -1, 0, -1, 0];
    const copy = new Uint8ClampedArray(data);
    for (let y = 1; y < h - 1; y++) {
      for (let x = 1; x < w - 1; x++) {
        for (let c = 0; c < 3; c++) {
          let sum = 0;
          for (let ky = -1; ky <= 1; ky++) {
            for (let kx = -1; kx <= 1; kx++) {
              const i = ((y + ky) * w + (x + kx)) * 4 + c;
              const k = kernel[(ky + 1) * 3 + (kx + 1)];
              sum += copy[i] * k;
            }
          }
          const i = (y * width + x) * 4 + c;
          data[i] = Math.min(255, Math.max(0, sum));
        }
      }
    }
    ctx.putImageData(imageData, 0, 0);
  };

  // --- POLYGON INTERACTION ---
  const getMousePos = (canvas, e) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY
    };
  };

  const handleMouseDown = (e) => {
  // ❌ JANGAN IJINKAN DRAGGING JIKA BELUM CAPTURED ATAU TIDAK ADA POLYGON
  if (!isCaptured || !polygon || !canvasRef.current) return;
  
  const pos = getMousePos(canvasRef.current, e);
  let index = -1;
  let minDist = Infinity;
  
  polygon.forEach((p, i) => {
    const dist = Math.hypot(p.x - pos.x, p.y - pos.y);
    if (dist < 40 && dist < minDist) {
      minDist = dist;
      index = i;
    }
  });
  
  if (index !== -1) {
    draggingPointIndex.current = index;
    dragOffset.current = { 
      x: polygon[index].x - pos.x, 
      y: polygon[index].y - pos.y 
    };
    addModuleLog(`✋ Menarik titik sudut #${index + 1}...`, "info");
  }
};

  const handleMouseMove = (e) => {
  // ❌ JANGAN IJINKAN DRAGGING JIKA BELUM CAPTURED
  if (draggingPointIndex.current === -1 || !isCaptured || !polygon || !canvasRef.current) return;
  
  const pos = getMousePos(canvasRef.current, e);
  const newPoly = [...polygon];
  newPoly[draggingPointIndex.current] = {
    x: Math.max(0, Math.min(canvasRef.current.width, pos.x + dragOffset.current.x)),
    y: Math.max(0, Math.min(canvasRef.current.height, pos.y + dragOffset.current.y))
  };
  setPolygon(newPoly);
};

  const handleMouseUp = () => { 
  if (draggingPointIndex.current !== -1 && isCaptured) {
    addModuleLog(`✅ Penyesuaian titik selesai.`, "success");
  }
  draggingPointIndex.current = -1; 
};
  
    // const addLog = (msg, type = "info") => {
    //   const timestamp = new Date().toLocaleTimeString();
    //   const prefix = type === "error" ? "[ERROR]" : type === "success" ? "[SUCCESS]" : "[INFO]";
    //   setLogs(prev => [`${prefix} ${msg} (${timestamp})`, ...prev].slice(0, 50));
    // };
    
  // --- LOOP ANIMASI PREVIEW ---
  // useEffect(() => {
  //   let animationFrame;
  //   const detect = () => {
  //     if (isCameraActive && videoRef.current && canvasRef.current) {
  //       const video = videoRef.current;
  //       const canvas = canvasRef.current;
  //       const ctx = canvas.getContext('2d');

  //       if (video.videoWidth > 0) {
  //         canvas.width = 800;
  //         canvas.height = 600;
  //         ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  //         if (!polygon) {
  //           setPolygon([
  //             { x: canvas.width * 0.15, y: canvas.height * 0.2 },
  //             { x: canvas.width * 0.85, y: canvas.height * 0.2 },
  //             { x: canvas.width * 0.85, y: canvas.height * 0.85 },
  //             { x: canvas.width * 0.15, y: canvas.height * 0.85 }
  //           ]);
  //         }

  //         if (polygon) {
  //           ctx.strokeStyle = "#00ffff";
  //           ctx.lineWidth = 3;
  //           ctx.beginPath();
  //           ctx.moveTo(polygon[0].x, polygon[0].y);
  //           polygon.forEach(p => ctx.lineTo(p.x, p.y));
  //           ctx.closePath();
  //           ctx.stroke();
  //           polygon.forEach(p => {
  //             ctx.fillStyle = "#ff0000";
  //             ctx.beginPath();
  //             ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
  //             ctx.fill();
  //           });
  //         }

  //         const previewData = canvas.toDataURL('image/jpeg', 0.5);
  //         window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: previewData }));
  //       }
  //     }
  //     animationFrame = requestAnimationFrame(detect);
  //   };
  //   detect();
  //   return () => cancelAnimationFrame(animationFrame);
  // }, [isCameraActive, polygon]);
  // --- LOOP ANIMASI PREVIEW ---
  // =========================================================================
  // PERBAIKAN LOOP PREVIEW 60 FPS: DRAWING SINKRON BEBAS DARI ACCIDENT BLANK
  // =========================================================================
  // =========================================================================
  // PIPELINE ANIMATION LOOP: KHUSUS UNTUK SENSOR WEBCAM STANDARD
  // =========================================================================
  // =========================================================================
// PIPELINE ANIMATION LOOP: KHUSUS UNTUK SENSOR WEBCAM STANDARD
// DENGAN PENGECEKAN STATE CAPTURED
// =========================================================================
useEffect(() => {
  let animationFrame;
  const detect = () => {
    // ✅ JIKA CAPTURED, LEWATI SEMUA PROSES WEBCAM
    if (isCapturedRef.current) {
      animationFrame = requestAnimationFrame(detect);
      return;
    }

    // JIKA CAPTURED DENGAN capturedFrameData, RENDER STATIS
    if (isCaptured && capturedFrameData) {
      renderFrameToCanvas(capturedFrameData);
      animationFrame = requestAnimationFrame(detect);
      return;
    }

    // LOOP WEBCAM STANDARD (HANYA JIKA TIDAK CAPTURED)
    if (isCameraActive && cameraSource === 'webcam' && canvasRef.current && videoRef.current) {
      const canvas = canvasRef.current;
      const ctx = canvas.getContext('2d');

      if (videoRef.current.videoWidth > 0) {
        canvas.width = 800;
        canvas.height = 600;
        ctx.drawImage(videoRef.current, 0, 0, canvas.width, canvas.height);
        
        if (!polygon && !isCaptured) {
          setPolygon([
            { x: canvas.width * 0.15, y: canvas.height * 0.2 },
            { x: canvas.width * 0.85, y: canvas.height * 0.2 },
            { x: canvas.width * 0.85, y: canvas.height * 0.85 },
            { x: canvas.width * 0.15, y: canvas.height * 0.85 }
          ]);
        }

        if (polygon) {
          ctx.strokeStyle = "#00ffff";
          ctx.lineWidth = 3;
          ctx.beginPath();
          ctx.moveTo(polygon[0].x, polygon[0].y);
          polygon.forEach(p => ctx.lineTo(p.x, p.y));
          ctx.closePath();
          ctx.stroke();
          
          polygon.forEach(p => {
            ctx.fillStyle = "#ff0000";
            ctx.beginPath();
            ctx.arc(p.x, p.y, 8, 0, Math.PI * 2);
            ctx.fill();
          });
        }

        const previewData = canvas.toDataURL('image/jpeg', 0.5);
        window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: previewData }));
      }
    }
    animationFrame = requestAnimationFrame(detect);
  };

  detect();
  return () => cancelAnimationFrame(animationFrame);
}, [isCameraActive, polygon, cameraSource, isCaptured, capturedFrameData]);

const resetCapture = () => {
  setIsCaptured(false);
  setCapturedFrameData(null);
  draggingPointIndex.current = -1;
  
  // ✅ KEMBALI KE POLYGON HASIL DETEKSI AI (JIKA ADA)
  if (lastDetectedPolygonRef.current) {
    setPolygon(lastDetectedPolygonRef.current);
  }
  
  // ✅ RESUME STREAM CZUR
  if (cameraSource === 'czur' && wsCmd.current?.readyState === WebSocket.OPEN) {
    addModuleLog("▶️ Stream CZUR di-resume.", "info");
  }
  
  addModuleLog("🔄 Mode capture di-reset, kembali ke stream live dengan polygon deteksi AI.", "info");
  showToast("Kembali ke Mode Live Stream", "info");
};


  // --- HANDLERS ---
  const handleFileChange = (e) => {
    const file = e.target.files[0];
    if (file) {
      const url = URL.createObjectURL(file);
      setSelectedFile(file);
      setHasFileBuffer(true);
      window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: url }));
      addModuleLog(`Berkas dimuat: ${file.name}`, "success");
    }
  };

  // const handleExtract = async () => {
  //   if (inputMode === 'camera' && (!isCameraActive || !polygon)) return;
  //   if (inputMode === 'file' && !selectedFile) return;

  //   setIsProcessing(true);
  //   showToast("Memulai Ekstraksi OCR...", "success");
  //   addModuleLog("Menjalankan pemrosesan citra & OCR Engine...");

  //   try {
  //     const resCanvas = resultCanvasRef.current;
  //     const ctx = resCanvas.getContext('2d');
  //     let blob;

  //     if (inputMode === 'camera') {
  //       const video = videoRef.current;
  //       const xs = polygon.map(p => p.x);
  //       const ys = polygon.map(p => p.y);
  //       const minX = Math.min(...xs);
  //       const maxX = Math.max(...xs);
  //       const minY = Math.min(...ys);
  //       const maxY = Math.max(...ys);
  //       const w = maxX - minX;
  //       const h = maxY - minY;

  //       const scaleX = video.videoWidth / 800;
  //       const scaleY = video.videoHeight / 600;

  //       resCanvas.width = w * scaleX;
  //       resCanvas.height = h * scaleY;
  //       ctx.drawImage(video, minX * scaleX, minY * scaleY, w * scaleX, h * scaleY, 0, 0, resCanvas.width, resCanvas.height);
        
  //       blob = await new Promise(r => resCanvas.toBlob(r, 'image/jpeg', 0.95));
  //     } else {
  //       blob = selectedFile;
  //     }

  //     const formData = new FormData();
  //     formData.append("image", blob, "capture.jpg");

  //     const response = await fetch(`${BASE_URL}/api/ocr/doc_img`, {
  //       method: "POST",
  //       body: formData
  //     });

  //     if (!response.ok) throw new Error("Gagal menghubungi server OCR.");
  //     const json = await response.json();

  //     setExtractedData({
  //       text: json.raw ? json.raw.split('\n') : ["[Data Kosong]"],
  //       visualization_base64: "data:image/jpeg;base64," + json.image,
  //       markdown_source: json.raw || ""
  //     });
  //     showToast("Ekstraksi Berhasil!", "success");
  //     addModuleLog("Ekstraksi OCR berhasil diselesaikan.", "success");

  //   } catch (err) {
  //     showToast("Gagal Memproses Dokumen", "error");
  //     addModuleLog(`Ekstraksi Gagal: ${err.message}`, "error");
  //   } finally {
  //     setIsProcessing(false);
  //   }
  // };

  // =========================================================================
// TAMBAHAN KEKURANGAN 1: SOLVER MATRIKS LINIER UNTUK PERSPEKTIF WARPING (CAMSCANNER STYLE)
// =========================================================================
const solveHomography = (src, dst) => {
  const M = [];
  const Y = [];
  for (let i = 0; i < 4; i++) {
    const u = dst[i].x; const v = dst[i].y;
    const x = src[i].x; const y = src[i].y;
    M.push([u, v, 1, 0, 0, 0, -u * x, -v * x]);
    M.push([0, 0, 0, u, v, 1, -u * y, -v * y]);
    Y.push(x); Y.push(y);
  }
  const N = 8;
  const A = M.map((row, i) => [...row, Y[i]]);
  for (let i = 0; i < N; i++) {
    let maxRow = i;
    for (let k = i + 1; k < N; k++) {
      if (Math.abs(A[k][i]) > Math.abs(A[maxRow][i])) maxRow = k;
    }
    const temp = A[i]; A[i] = A[maxRow]; A[maxRow] = temp;
    const pivot = A[i][i];
    if (Math.abs(pivot) < 1e-10) return null;
    for (let k = 0; k < N; k++) {
      if (k !== i) {
        const factor = A[k][i] / pivot;
        for (let j = i; j <= N; j++) A[k][j] -= factor * A[i][j];
      }
    }
    for (let j = i; j <= N; j++) A[i][j] /= pivot;
  }
  const h = A.map(row => row[N]);
  return { a: h[0], b: h[1], c: h[2], d: h[3], e: h[4], f: h[5], g: h[6], h: h[7] };
};

  // const handleExtract = async () => {
  //   if (inputMode === 'camera' && (!isCameraActive || !polygon)) return; //[cite: 29]
  //   if (inputMode === 'file' && !selectedFile) return; //[cite: 29]

  //   setIsProcessing(true); //[cite: 29]
  //   showToast("Memulai Ekstraksi OCR...", "success"); //[cite: 29]
  //   addModuleLog("Menjalankan pemrosesan citra & OCR Engine..."); //[cite: 29]

  //   try {
  //     const resCanvas = resultCanvasRef.current; //[cite: 29]
  //     const ctx = resCanvas.getContext('2d'); //[cite: 29]
  //     let blob;

  //     if (inputMode === 'camera') {
  //       // Trigger Shutter fisik opsional jika user mengklik eksekusi langsung dari CZUR
  //       if (cameraSource === 'czur' && !isCaptured && wsCmd.current?.readyState === WebSocket.OPEN) {
  //         const targetPath = "c:\\scan_tmp.jpg";
  //         const cmdRawString = '{"id": 13, "index": 0, "file": "' + targetPath.replace(/\\/g, "\\\\") + '", "dpi": 300, "quality": 90, "color": 0, "round": 0, "adjust": 0, "bcr": 0, "bpd": 0, "compress": 1}';
  //         wsCmd.current.send(cmdRawString);
  //         await new Promise(r => setTimeout(r, 1200));
  //       }

  //       // =========================================================================
  //       // TAMBAHAN KEKURANGAN 2: PERSPEKTIF WARPING BERBASIS TITIK JANGKAR POLYGON
  //       // =========================================================================
  //       const sourceFrame = isCaptured ? capturedFrameData : lastFrameRef.current;
        
  //       const img = new Image();
  //       await new Promise((resolve) => {
  //         img.onload = () => {
  //           const trueW = img.width;
  //           const trueH = img.height;

  //           // Konversi posisi poin koordinat UI (800x600) ke skala piksel asli gambar (True Size)
  //           const srcPoints = [
  //             { x: (polygon[0].x / 800) * trueW, y: (polygon[0].y / 600) * trueH },
  //             { x: (polygon[1].x / 800) * trueW, y: (polygon[1].y / 600) * trueH },
  //             { x: (polygon[2].x / 800) * trueW, y: (polygon[2].y / 600) * trueH },
  //             { x: (polygon[3].x / 800) * trueW, y: (polygon[3].y / 600) * trueH }
  //           ];

  //           // Hitung dimensi output kertas hasil penarikan sudut maksimum
  //           let destWidth = Math.round(Math.max(
  //             Math.hypot(srcPoints[1].x - srcPoints[0].x, srcPoints[1].y - srcPoints[0].y),
  //             Math.hypot(srcPoints[2].x - srcPoints[3].x, srcPoints[2].y - srcPoints[3].y)
  //           ));
  //           let destHeight = Math.round(Math.max(
  //             Math.hypot(srcPoints[3].x - srcPoints[0].x, srcPoints[3].y - srcPoints[0].y),
  //             Math.hypot(srcPoints[2].x - srcPoints[1].x, srcPoints[2].y - srcPoints[1].y)
  //           ));

  //           // Batasi resolusi maksimal demi performa rendering browser yang stabil
  //           const MAX_DIM = 1200;
  //           if (destWidth > MAX_DIM || destHeight > MAX_DIM) {
  //             const scale = MAX_DIM / Math.max(destWidth, destHeight);
  //             destWidth = Math.round(destWidth * scale);
  //             destHeight = Math.round(destHeight * scale);
  //           }

  //           resCanvas.width = destWidth;
  //           resCanvas.height = destHeight;

  //           // Jalankan algoritma pemetaan Homography proyeksi siber
  //           const coeffs = solveHomography(srcPoints, [
  //             { x: 0, y: 0 }, { x: destWidth - 1, y: 0 },
  //             { x: destWidth - 1, y: destHeight - 1 }, { x: 0, y: destHeight - 1 }
  //           ]);

  //           if (coeffs) {
  //             const tempCanvas = document.createElement('canvas');
  //             tempCanvas.width = trueW; tempCanvas.height = trueH;
  //             const tempCtx = tempCanvas.getContext('2d');
  //             tempCtx.drawImage(img, 0, 0);

  //             const srcData = tempCtx.getImageData(0, 0, trueW, trueH).data;
  //             const destImgData = ctx.createImageData(destWidth, destHeight);
  //             const destData = destImgData.data;

  //             const { a, b, c, d, e, f, g, h } = coeffs;

  //             // Interpolasi bilinear untuk meratakan piksel dokumen agar tegak lurus sempurna
  //             for (let v = 0; v < destHeight; v++) {
  //               for (let u = 0; u < destWidth; u++) {
  //                 const denom = g * u + h * v + 1;
  //                 const srcX = (a * u + b * v + c) / denom;
  //                 const srcY = (d * u + e * v + f) / denom;
  //                 const x0 = Math.floor(srcX); const y0 = Math.floor(srcY);
  //                 const x1 = Math.min(x0 + 1, trueW - 1); const y1 = Math.min(y0 + 1, trueH - 1);
  //                 const dx = srcX - x0; const dy = srcY - y0;

  //                 if (x0 >= 0 && x1 < trueW && y0 >= 0 && y1 < trueH) {
  //                   const idx00 = (y0 * trueW + x0) * 4; const idx10 = (y0 * trueW + x1) * 4;
  //                   const idx01 = (y1 * trueW + x0) * 4; const idx11 = (y1 * trueW + x1) * 4;
  //                   const destIdx = (v * destWidth + u) * 4;

  //                   for (let ch = 0; ch < 4; ch++) {
  //                     destData[destIdx + ch] = 
  //                       (1 - dx) * (1 - dy) * srcData[idx00 + ch] + dx * (1 - dy) * srcData[idx10 + ch] +
  //                       (1 - dx) * dy * srcData[idx01 + ch] + dx * dy * srcData[idx11 + ch];
  //                   }
  //                 }
  //               }
  //             }
  //             ctx.putImageData(destImgData, 0, 0);
  //           }
  //           resolve();
  //         };
  //         img.src = sourceFrame;
  //       });
        
  //       blob = await new Promise(r => resCanvas.toBlob(r, 'image/jpeg', 0.95));
  //     } else {
  //       blob = selectedFile;
  //     }

  //     const formData = new FormData(); //[cite: 29]
  //     formData.append("image", blob, "capture.jpg"); //[cite: 29]

  //     const response = await fetch(`${BASE_URL}/api/ocr/doc_img`, { //[cite: 29]
  //       method: "POST", //[cite: 29]
  //       body: formData //[cite: 29]
  //     });

  //     if (!response.ok) throw new Error("Gagal menghubungi server OCR."); //[cite: 29]
  //     const json = await response.json(); //[cite: 29]

  //     setExtractedData({
  //       text: json.raw ? json.raw.split('\n') : ["[Data Kosong]"], //[cite: 29]
  //       visualization_base64: "data:image/jpeg;base64," + json.image, //[cite: 29]
  //       markdown_source: json.raw || "" //[cite: 29]
  //     });
  //     showToast("Ekstraksi Berhasil!", "success"); //[cite: 29]
  //     addModuleLog("Ekstraksi OCR berhasil diselesaikan.", "success"); //[cite: 29]

  //   } catch (err) {
  //     showToast("Gagal Memproses Dokumen", "error"); //[cite: 29]
  //     addModuleLog(`Ekstraksi Gagal: ${err.message}`, "error"); //[cite: 29]
  //   } finally {
  //     setIsProcessing(false); //[cite: 29]
  //   }
  // };

  const handleExtract = async () => {
  if (inputMode === 'camera' && (!isCameraActive || !polygon)) return;
  if (inputMode === 'file' && !selectedFile) return;

  setIsProcessing(true);
  showToast("Memulai Ekstraksi OCR...", "success");
  addModuleLog("Menjalankan pemrosesan citra & OCR Engine...");

  try {
    const resCanvas = resultCanvasRef.current;
    const ctx = resCanvas.getContext('2d');
    let blob;

    if (inputMode === 'camera') {
      // Trigger Shutter fisik opsional jika user mengklik eksekusi langsung dari CZUR
      if (cameraSource === 'czur' && !isCaptured && wsCmd.current?.readyState === WebSocket.OPEN) {
        const targetPath = "c:\\scan_tmp.jpg";
        const cmdRawString = '{"id": 13, "index": 0, "file": "' + targetPath.replace(/\\/g, "\\\\") + '", "dpi": 300, "quality": 90, "color": 0, "round": 0, "adjust": 0, "bcr": 0, "bpd": 0, "compress": 1}';
        wsCmd.current.send(cmdRawString);
        await new Promise(r => setTimeout(r, 1200));
      }

      const sourceFrame = isCaptured ? capturedFrameData : lastFrameRef.current;
      
      const img = new Image();
      await new Promise((resolve) => {
        img.onload = () => {
          const trueW = img.width;
          const trueH = img.height;

          const srcPoints = [
            { x: (polygon[0].x / 800) * trueW, y: (polygon[0].y / 600) * trueH },
            { x: (polygon[1].x / 800) * trueW, y: (polygon[1].y / 600) * trueH },
            { x: (polygon[2].x / 800) * trueW, y: (polygon[2].y / 600) * trueH },
            { x: (polygon[3].x / 800) * trueW, y: (polygon[3].y / 600) * trueH }
          ];

          let destWidth = Math.round(Math.max(
            Math.hypot(srcPoints[1].x - srcPoints[0].x, srcPoints[1].y - srcPoints[0].y),
            Math.hypot(srcPoints[2].x - srcPoints[3].x, srcPoints[2].y - srcPoints[3].y)
          ));
          let destHeight = Math.round(Math.max(
            Math.hypot(srcPoints[3].x - srcPoints[0].x, srcPoints[3].y - srcPoints[0].y),
            Math.hypot(srcPoints[2].x - srcPoints[1].x, srcPoints[2].y - srcPoints[1].y)
          ));

          const MAX_DIM = 1200;
          if (destWidth > MAX_DIM || destHeight > MAX_DIM) {
            const scale = MAX_DIM / Math.max(destWidth, destHeight);
            destWidth = Math.round(destWidth * scale);
            destHeight = Math.round(destHeight * scale);
          }

          resCanvas.width = destWidth;
          resCanvas.height = destHeight;

          const coeffs = solveHomography(srcPoints, [
            { x: 0, y: 0 }, { x: destWidth - 1, y: 0 },
            { x: destWidth - 1, y: destHeight - 1 }, { x: 0, y: destHeight - 1 }
          ]);

          if (coeffs) {
            const tempCanvas = document.createElement('canvas');
            tempCanvas.width = trueW; tempCanvas.height = trueH;
            const tempCtx = tempCanvas.getContext('2d');
            tempCtx.drawImage(img, 0, 0);

            const srcData = tempCtx.getImageData(0, 0, trueW, trueH).data;
            const destImgData = ctx.createImageData(destWidth, destHeight);
            const destData = destImgData.data;

            const { a, b, c, d, e, f, g, h } = coeffs;

            for (let v = 0; v < destHeight; v++) {
              for (let u = 0; u < destWidth; u++) {
                const denom = g * u + h * v + 1;
                const srcX = (a * u + b * v + c) / denom;
                const srcY = (d * u + e * v + f) / denom;
                const x0 = Math.floor(srcX); const y0 = Math.floor(srcY);
                const x1 = Math.min(x0 + 1, trueW - 1); const y1 = Math.min(y0 + 1, trueH - 1);
                const dx = srcX - x0; const dy = srcY - y0;

                if (x0 >= 0 && x1 < trueW && y0 >= 0 && y1 < trueH) {
                  const idx00 = (y0 * trueW + x0) * 4; const idx10 = (y0 * trueW + x1) * 4;
                  const idx01 = (y1 * trueW + x0) * 4; const idx11 = (y1 * trueW + x1) * 4;
                  const destIdx = (v * destWidth + u) * 4;

                  for (let ch = 0; ch < 4; ch++) {
                    destData[destIdx + ch] = 
                      (1 - dx) * (1 - dy) * srcData[idx00 + ch] + dx * (1 - dy) * srcData[idx10 + ch] +
                      (1 - dx) * dy * srcData[idx01 + ch] + dx * dy * srcData[idx11 + ch];
                  }
                }
              }
            }
            ctx.putImageData(destImgData, 0, 0);
          }
          resolve();
        };
        img.src = sourceFrame;
      });
      
      blob = await new Promise(r => resCanvas.toBlob(r, 'image/jpeg', 0.95));
    } else {
      blob = selectedFile;
    }

    // ✅ PERBAIKAN: Gunakan FormData dengan benar
    const formData = new FormData();
    // Pastikan nama field sesuai dengan yang diharapkan backend (file)
    formData.append("file", blob, "capture.jpg");

    // ✅ PERBAIKAN: Endpoint baru
    const response = await fetch(`http://localhost:8001/parse-document`, {
      method: "POST",
      body: formData,
      // Jangan set Content-Type! Biarkan browser mengatur dengan boundary
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error("Server error:", response.status, errorText);
      throw new Error(`Gagal menghubungi server OCR (${response.status}): ${errorText}`);
    }

    const json = await response.json();

    // ✅ PERBAIKAN: Format response baru - data ada di dalam json.data
    if (json.status === 'success' && json.data) {
      // ✅ text bisa berupa array atau string
      let textArray = [];
      if (Array.isArray(json.data.text)) {
        textArray = json.data.text;
      } else if (typeof json.data.text === 'string') {
        textArray = json.data.text.split('\n').filter(line => line.trim());
      } else {
        textArray = ["[Data Kosong]"];
      }

      // ✅ visualisasi base64 sudah dalam format data:image/jpeg;base64,...
      let visualBase64 = json.data.visualization_base64 || "";
      
      // Jika tidak ada visualisasi, buat placeholder
      if (!visualBase64) {
        visualBase64 = "data:image/jpeg;base64," + "";
      }

      setExtractedData({
        text: textArray,
        visualization_base64: visualBase64,
        markdown_source: json.data.markdown_source || json.data.text || ""
      });
      
      showToast(`Ekstraksi Berhasil! ${textArray.length} teks ditemukan`, "success");
      addModuleLog(`Ekstraksi OCR berhasil: ${textArray.length} teks ditemukan`, "success");
    } else {
      throw new Error(json.detail || "Response tidak valid dari server");
    }

  } catch (err) {
    console.error("OCR Error:", err);
    showToast(`Gagal Memproses Dokumen: ${err.message}`, "error");
    addModuleLog(`Ekstraksi Gagal: ${err.message}`, "error");
    
    // Set data kosong agar tidak menampilkan error
    setExtractedData({
      text: [`[Error] ${err.message}`],
      visualization_base64: "",
      markdown_source: `Error: ${err.message}`
    });
  } finally {
    setIsProcessing(false);
  }
};

  const renderResultContent = () => {
    if (!extractedData) return (
      <div className="flex flex-col items-center justify-center h-full opacity-20 py-10">
        <Scan size={48} className={isProcessing ? "animate-pulse text-white" : ""} />
        <span className="text-[14px] text-white font-black uppercase tracking-[0.3em] mt-4">Menunggu Output Data</span>
      </div>
    );

    return (
      <div className="w-full animate-in fade-in duration-500 overflow-y-auto custom-scrollbar h-full text-left">
        {subTab === 'text' && (
          <div className="space-y-1">
            {extractedData.text.map((line, i) => (
              <div key={i} className="flex gap-4 group">
                <span className="text-[10px] text-zinc-700 w-6 shrink-0 mt-1">{i+1}</span>
                <span className="text-[13px] text-[#00ffff]">{line}</span>
              </div>
            ))}
          </div>
        )}
        {subTab === 'visual' && (
          <div className="flex justify-center">
             <img src={extractedData.visualization_base64} className="max-w-full border-2 border-[#00ffff]/20 rounded" alt="OCR Visual" />
          </div>
        )}
        {subTab === 'markdown' && (
          <pre className="text-[11px] text-zinc-400 whitespace-pre-wrap">{extractedData.markdown_source}</pre>
        )}
      </div>
    );
  };

  return (
    <div className="flex-1 p-6 flex flex-col gap-6 overflow-y-auto custom-scrollbar font-mono">
      {/* KOMPONEN TOAST GLOBAL */}
      <AnimatePresence>
        {toast.show && (
          <motion.div 
            initial={{ opacity: 0, x: 50 }} 
            animate={{ opacity: 1, x: 0 }} 
            exit={{ opacity: 0, x: 50 }} 
            className={`fixed top-12 right-12 z-[9999] flex items-center gap-3 px-6 py-3 border-2 shadow-2xl backdrop-blur-md rounded-sm ${
              toast.type === 'success' 
                ? 'bg-emerald-500/10 border-emerald-500 text-emerald-400' 
                : 'bg-rose-500/10 border-rose-500 text-rose-400'
            }`}
          >
            <span className="text-[18px] font-black uppercase tracking-widest">{toast.message}</span>
            <button onClick={() => setToast({ ...toast, show: false })} className="hover:text-white transition-colors">
              <X size={18} />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
          
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start shrink-0">
        
        {/* PANEL KONTROL */}
        <div className="border-2 border-[#00ffff]/40 bg-zinc-900/60 p-5 relative rounded-sm shadow-2xl flex flex-col gap-4">
          <div className="absolute -top-[12px] left-6 bg-white text-black px-4 py-0.5 text-[18px] font-black uppercase z-20 shadow-md">OCR Control Panel</div>
          
          <div className="space-y-4">
            {/* =========================================================================
                PERBAIKAN LAYOUT: SELECTBOX DROPDOWN SENSOR SINKRONISASI MATRIKS CZUR & WEBCAM
            ========================================================================= */}
            <div className="space-y-2 text-left pt-2">
              <label className="text-[14px] text-zinc-400 font-bold block uppercase tracking-widest">
                Sumber Sensor Kamera:
              </label>
              <select 
                value={cameraSource} 
                onChange={(e) => {
                  if (isCameraActive) stopCamera(); // Hentikan sensor aktif sebelum swap perangkat
                  setCameraSource(e.target.value);
                  addModuleLog(`Sumber kamera OCR dialihkan ke: ${e.target.value.toUpperCase()}`);
                }}
                className="w-full bg-black border-2 border-[#00ffff]/20 p-2.5 text-[#00ffff] text-[14px] font-black uppercase outline-none focus:border-[#00ffff] transition-all cursor-pointer font-mono"
              >
                <option value="czur">CZUR Scanner Hardware (High-Resolution API)</option>
                <option value="webcam">Webcam Internal / USB Standard Camera</option>
              </select>
            </div>

            <div className="space-y-2 text-left">
              <label className="text-[16px] text-white font-black block uppercase tracking-widest pt-2">Metode Input:</label>
              <select 
                value={inputMode}
                onChange={(e) => {
                   setInputMode(e.target.value);
                   if (e.target.value === 'file') stopCamera();
                }}
                className="w-full bg-black border-2 border-[#00ffff]/20 p-2.5 text-[#00ffff] text-[14px] font-black uppercase outline-none focus:border-[#00ffff] transition-all cursor-pointer font-mono"
              >
                <option value="camera">📷 Live Camera</option>
                <option value="file">📂 Unggah Berkas Lokal</option>
              </select>
            </div>

            {inputMode === 'camera' ? (
              <div className="relative aspect-[4/3] bg-black border-2 border-[#00ffff]/10 overflow-hidden group cursor-crosshair rounded-sm">
                {/* Elemen video virtual hanya mengikat resource streaming jika menggunakan mode webcam standard */}
                {cameraSource === 'webcam' && (
                  <video ref={videoRef} autoPlay playsInline className="hidden" />
                )}
                
                <canvas 
                  ref={canvasRef} 
                  onMouseDown={handleMouseDown}
                  onMouseMove={handleMouseMove}
                  onMouseUp={handleMouseUp}
                  onMouseLeave={handleMouseUp}
                  className="w-full h-full object-contain relative z-10" 
                />
                
                {!isCameraActive && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center bg-zinc-800/60 border border-[#00ffff]/20 rounded-sm z-20">
                    <Camera size={40} className="text-white mb-2 animate-pulse" />
                    <span className="text-[11px] font-black text-zinc-400 uppercase tracking-widest">Umpan Sensor Offline</span>
                  </div>
                )}

                {/* =========================================================================
                    TAMBAHAN KEKURANGAN: RE-INSERT BADGE INDIKATOR LOCK CORNER ADJUSTMENT
                ========================================================================= */}
                {isCaptured && (
                  <div className="absolute top-4 left-4 bg-amber-500 text-black font-black text-[10px] px-3 py-1 uppercase tracking-wider rounded-sm z-30 shadow-md border border-black/10">
                    🔒 Mode Penyesuaian Sudut (Statis)
                  </div>
                )}
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <button 
                  onClick={() => fileInputRef.current.click()} 
                  className={`py-10 border-2 border-dashed text-[16px] px-4 font-black transition-all flex flex-col items-center justify-center gap-3 group rounded-sm ${hasFileBuffer ? 'border-[#00ffff] bg-[#00ffff]/10 text-[#00ffff]' : 'border-[#00ffff]/40 bg-[#00ffff]/5 text-zinc-500 hover:text-[#00ffff]'}`}
                >
                  <Folder size={32} />
                  <span>{hasFileBuffer ? "Ganti Gambar" : "Klik Untuk Memilih Berkas"}</span>
                </button>
                <input type="file" ref={fileInputRef} className="hidden" accept="image/*" onChange={handleFileChange} />
              </div>
            )}
          </div>

          {/* =========================================================================
              BAGIAN 7: PEROMBAKAN GRID TOMBOL OPERASIONAL SUITE CORES
          ========================================================================= */}
          <div className="grid grid-cols-2 gap-2 mt-2">
            {inputMode === 'camera' && (
              <>
                {/* TOMBOL A: AKTIFKAN / STOP STREAM SENSOR */}
                <button 
                  type="button"
                  onClick={isCameraActive ? stopCamera : startCamera}
                  className={`py-3 border-2 font-black text-[13px] uppercase flex items-center justify-center gap-1.5 transition-all rounded-sm font-mono ${isCameraActive ? 'bg-zinc-800 border-zinc-700 text-zinc-400' : 'bg-emerald-600 border-emerald-600 text-white'}`}
                >
                  {isCameraActive ? <Square size={14} /> : <Play size={14} />}
                  {isCameraActive ? "Stop Camera" : "Start Camera"}
                </button>

                {/* TOMBOL B: BIDIK CAPTURE / RELEASE UNTUK LIVE KEMBALI */}
                <button 
                  type="button"
                  onClick={isCaptured ? resetCapture : triggerCaptureStage}
                  disabled={!isCameraActive}
                  className={`py-3 border-2 font-black text-[13px] uppercase flex items-center justify-center gap-1.5 transition-all rounded-sm font-mono ${
                    !isCameraActive ? 'border-zinc-800 text-zinc-600 bg-zinc-900 cursor-not-allowed opacity-40' :
                    isCaptured ? 'bg-amber-600 border-amber-600 text-white shadow-lg animate-pulse' : 'bg-blue-600 border-blue-600 text-white'
                  }`}
                >
                  {isCaptured ? (
                    <>
                      <RefreshCw size={14} className="animate-spin-slow" />
                      Reset & Live Stream
                    </>
                  ) : (
                    <>
                      <CameraIcon size={14} />
                      Capture & Adjust
                    </>
                  )}
                </button>
              </>
            )}

            {/* TOMBOL UTAMA JALANKAN OCR ENGINE */}
            <button 
              onClick={handleExtract}
              disabled={(inputMode === 'camera' && !isCameraActive) || (inputMode === 'file' && !hasFileBuffer) || isProcessing}
              className={`py-3 border-2 font-black text-[14px] uppercase flex items-center justify-center gap-2 transition-all rounded-sm font-mono ${((inputMode === 'camera' && isCameraActive) || (inputMode === 'file' && hasFileBuffer)) && !isProcessing ? 'bg-[#00ffff] border-[#00ffff] text-black shadow-[0_0_15px_#00ffff44]' : 'bg-zinc-800 border-zinc-700 text-zinc-500 disabled:opacity-50'} col-span-2`}
            >
              {isProcessing ? <RefreshCw size={14} className="animate-spin" /> : <Scan size={14} />}
              Jalankan OCR Engine
            </button>
          </div>
        </div>

        {/* PANEL HASIL RECOGNITION */}
        <div className="border-2 border-[#00ffff]/40 bg-zinc-900/60 p-5 relative rounded-sm shadow-2xl flex flex-col min-h-[400px]">
           <div className="absolute -top-[12px] left-6 bg-white text-black px-4 py-0.5 text-[18px] font-black uppercase z-20 shadow-md">Data Extraction Stream</div>
           
           <div className="flex gap-1 mb-4 bg-black/40 p-1 pt-2 border border-[#00ffff]/10">
              {['text', 'visual', 'markdown'].map(t => (
                <button 
                  key={t}
                  onClick={() => setSubTab(t)}
                  className={`flex-1 py-1.5 text-[14px] border border-l border-[#00ffff]/40 font-black uppercase transition-all ${subTab === t ? 'bg-[#00ffff] text-black shadow-[inset_0_0_10px_rgba(0,0,0,0.2)]' : 'text-white hover:text-[#00ffff]'}`}
                >
                  {t}
                </button>
              ))}
           </div>

           <div className="flex-1 bg-black/60 border border-[#00ffff]/5 p-4 rounded-sm min-h-[300px] shadow-inner">
              {renderResultContent()}
           </div>
        </div>
      </div>

      <canvas ref={resultCanvasRef} className="hidden" />

      <style jsx>{`
        .custom-scrollbar::-webkit-scrollbar { width: 4px; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(0, 255, 255, 0.2); border-radius: 10px; }
        .custom-scrollbar::-webkit-scrollbar-track { background: rgba(0, 0, 0, 0.2); }
      `}</style>
    </div>
  );
};

export default App;