"use client";
import React, { useState, useEffect, useRef } from 'react';
import { 
  Camera, 
  Activity, 
  Terminal as TerminalIcon,
  Scan,
  Database,
  Loader2,
  User,
  Zap,
  Power,
  Save,
  Search,
  Trash2,
  Eye,
  ShieldCheck,
  UserCheck,
  Video,
  CheckCircle,
  Dna,
  ShieldAlert, ImageIcon, Upload, VideoOff, Cpu, Palette, Download, Layers
} from 'lucide-react';
import toast, { Toaster } from 'react-hot-toast';

/**
 * FaceRecognitionModule
 * Modul Pengenalan Wajah dengan sistem pemilihan personel berbasis SelectBox.
 * PERBAIKAN: SelectBox kini hanya muncul di tab Pendaftaran (Enrollment).
 */
const FaceRecognitionModule = ({ activeTab }) => {
  const baseUrl = "http://localhost:5160";
  
  // State dasar sistem
  const [logs, setLogs] = useState([`[SYSTEM] Face Recognition Engine v3.2 Online.`]);
  const [isConnected, setIsConnected] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [biometricRecords, setBiometricRecords] = useState([]);
  const [faceAttributes, setFaceAttributes] = useState(null);
  const [matchResult, setMatchResult] = useState(null);
  const [statusMsg, setStatusMsg] = useState("Standby");

  // State untuk data personel
  const [availableUsers, setAvailableUsers] = useState([]);
  const [isLoadingUsers, setIsLoadingUsers] = useState(true);
  const [userData, setUserData] = useState({ userId: "", name: "" });
  // State tambahan untuk mengunci ID kamera OBSBOT Tiny 3
  const [targetCameraId, setTargetCameraId] = useState("");
  // =========================================================================
  // FIX CRITICAL: Menambahkan Deklarasi State 'image' yang Hilang
  // =========================================================================
  const [image, setImage] = useState(null);
  
  // Refs untuk canvas dan polling kamera
  const pollingRef = useRef(null);
  const rembgPollingRef = useRef(null); // FIX: Thread interval khusus terisolasi untuk fitur RemBG
  const cameraCanvasRef = useRef(null);
  const resultCanvasRef = useRef(null);
  
  const isConnectedRef = useRef(false);

  const [bgColor, setBgColor] = useState('transparent');

  // --- STATE TAMBAHAN UNTUK SMART LIGHTNING (WEB SERIAL) ---
  const [serialPort, setSerialPort] = useState(null);
  const [isSerialConnected, setIsSerialConnected] = useState(false);
  const [baudRate, setBaudRate] = useState(9600);
  const [pairedPorts, setPairedPorts] = useState([]);
  const [selectedPortIndex, setSelectedPortIndex] = useState(-1);
  const [serialSupported, setSerialSupported] = useState(true);
  const [autoScroll, setAutoScroll] = useState(true);
  const [serialLogs, setSerialLogs] = useState([]);

  // State Simulasi Fisik Lampu LED Circuit Board
  const [led1, setLed1] = useState(false); // Pin A0 (Merah)
  const [led2, setLed2] = useState(false); // Pin A1 (Kuning)
  const [led3, setLed3] = useState(false); // Pin A2 (Biru)

  // References Stream I/O Serial Terisolasi
  const terminalEndRef = useRef(null);
  const writerRef = useRef(null);
  const readerRef = useRef(null);
  const keepReadingRef = useRef(false);

  useEffect(() => {
    isConnectedRef.current = isConnected;
  }, [isConnected]);

  // Auto-scroll panel console terminal log serial secara real-time
  useEffect(() => {
    if (autoScroll && terminalEndRef.current) {
      terminalEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [serialLogs, autoScroll]);

  // Inisialisasi: Ambil daftar personel dari database
  useEffect(() => {
    const fetchUsers = async () => {
      try {
        setIsLoadingUsers(true);
        const response = await fetch(`${baseUrl}/api/face/data_personal`);
        if (response.ok) {
          const data = await response.json();
          const sortedData = data.sort((a, b) => a.UserID - b.UserID);
          setAvailableUsers(sortedData);
          addLog("Database personel berhasil disinkronkan.", "success");
        }
      } catch (error) {
        addLog("Gagal mengambil daftar personel dari server.", "error");
      } finally {
        setIsLoadingUsers(false);
      }
    };

    // =========================================================================
    // SINKRONISASI SUMBER KAMERA: Memprioritaskan Kamera OBSBOT Tiny 3
    // =========================================================================
    async function deteksiKameraObsbot() {
      try {
        // Memicu prompt izin akses kamera di browser
        await navigator.mediaDevices.getUserMedia({ video: true });
        const perantiList = await navigator.mediaDevices.enumerateDevices();
        const senaraiKamera = perantiList.filter(d => d.kind === 'videoinput');

        // Cari label spesifik milik OBSBOT Tiny 3 sesuai hardware device descriptor
        const obsbotTiny = senaraiKamera.find(d => d.label.includes("OBSBOT Tiny 3"));
        if (obsbotTiny) {
          setTargetCameraId(obsbotTiny.deviceId);
          addLog(`Kamera OBSBOT Tiny 3 berhasil diprioritaskan! ID: [${obsbotTiny.deviceId.substring(0, 8)}...]`, "success");
        } else if (senaraiKamera.length > 0) {
          setTargetCameraId(senaraiKamera[0].deviceId);
          addLog("OBSBOT Tiny 3 tidak dikesan, menggunakan kamera default sistem.", "info");
        } else {
          addLog("Perangkat kamera input tidak terdeteksi pada sistem OS.", "error");
        }
      } catch (err) {
        console.error("Gagal enumerasi peranti kamera:", err);
        addLog("Akses izin kamera ditolak oleh browser.", "error");
      }
    }

    fetchUsers();
    deteksiKameraObsbot();

    // --- DETEKSI KETERSEDIAAN WEB SERIAL API PADA BROWSER ---
    if (typeof window !== 'undefined') {
      if ('serial' in navigator) {
        setSerialSupported(true);
        loadPairedPorts();
        navigator.serial.addEventListener('connect', loadPairedPorts);
        navigator.serial.addEventListener('disconnect', handleDeviceDisconnect);
      } else {
        setSerialSupported(false);
        addSerialLog('SISTEM', 'Web Serial API tidak didukung oleh pelayar ini.', 'error');
      }
    }

    return () => {
      stopCamera();
      // Bersihkan listener serial saat unmount
      if (typeof window !== 'undefined' && 'serial' in navigator) {
        navigator.serial.removeEventListener('connect', loadPairedPorts);
        navigator.serial.removeEventListener('disconnect', handleDeviceDisconnect);
      }
    };
  }, []);

  // Sinkronisasi data saat user dipilih
  useEffect(() => {
    if (activeTab === 'face_enrollment' || activeTab === 'face_verification') {
      // Reset hasil matching saat pindah tab agar tidak membingungkan
      setMatchResult(null);
      setFaceAttributes(null);
    }
    
    if (userData.userId) {
      loadBiometricData(userData.userId);
    } else {
      setBiometricRecords([]);
    }
  }, [activeTab, userData.userId]);

  

  const addLog = (message, type = "info") => {
    const time = new Date().toLocaleTimeString();
    const prefix = type === "error" ? "[ERROR]" : type === "success" ? "[SUCCESS]" : "[INFO]";
    
    setLogs(prev => {
      const newEntry = `${prefix} ${message} (${time})`;
      // Cek apakah pesan terakhir sama persis untuk menghindari duplikasi visual
      if (prev.length > 0 && prev[0] === newEntry) return prev;
      return [newEntry, ...prev].slice(0, 50);
    });
  };

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('scanner:logs-sync', { detail: logs }));
  }, [logs]);

  // Tambahkan state baru khusus untuk fitur RemBG (Hapus Background)
  // // --- STATE KHUSUS REMBG (HAPUS BACKGROUND)[cite: 24] ---
  const [rembgData, setRembgData] = useState({
    inputMode: 'upload', 
    isLiveActive: false,
    selectedFile: null,
    previewUrl: null,
    model: 'u2net',
    loading: false,
    result: { image: null, mask: null },
    bgColor: 'transparent' // State warna background[cite: 24]
  });

  const REMBG_API_URL = 'http://localhost:5000/api/remove-bg';

 

  // --- FUNGSI UNDUH (DENGAN BACKGROUND FLATTEN)[cite: 23] ---
  const downloadFlattenedImage = (dataUrl, filename, backgroundColor) => {
    if (backgroundColor === 'transparent') {
      const link = document.createElement('a');
      link.href = dataUrl;
      link.download = filename;
      link.click();
      return;
    }

    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = img.width;
      canvas.height = img.height;
      const ctx = canvas.getContext('2d');

      // Isi background solid[cite: 23]
      ctx.fillStyle = backgroundColor;
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      // Gambar objek di atas background[cite: 23]
      ctx.drawImage(img, 0, 0);

      const link = document.createElement('a');
      link.href = canvas.toDataURL('image/png');
      link.download = filename;
      link.click();
    };
    img.src = dataUrl;
  };

  // =========================================================================
  // FIX MUTLAK & AUTOMATIC CAM INITIALIZER: Fitur Hapus Background Mandiri
  // Jika Kamera Utama Offline, Fungsi Ini Otomatis Menyalakan Sensor OBSBOT
  // =========================================================================
  const toggleRembgCamera = async () => {
    console.log("====================================================");
    console.log("[DEBUG REMBG] Tombol 'Start/Stop Stream' Ditekan.");
    console.log(`[DEBUG REMBG] Status Kamera -> isConnectedRef: ${isConnectedRef.current}`);
    console.log(`[DEBUG REMBG] Objek Video -> localVideoRef: ${localVideoRef.current ? "READY" : "NULL"}`);
    console.log("====================================================");

    // 1. JIKA STREAM REMBG SEDANG AKTIF, SEGERA HENTIKAN STREAM LOG LOKAL
    if (rembgData.isLiveActive) {
      console.log("[DEBUG REMBG] Menghentikan thread interval RemBG.");
      if (rembgPollingRef.current) {
        clearInterval(rembgPollingRef.current);
        rembgPollingRef.current = null;
      }
      setRembgData(prev => ({ ...prev, isLiveActive: false, previewUrl: null, selectedFile: null }));
      addLog("Sensor optik RemBG dinonaktifkan.", "info");
      return;
    } 

    // 2. JIKA SENSOR BELUM AKTIF / NULL, OTOMATIS START SENSOR INTERNAL DI SINI
    if (!isConnectedRef.current || !localVideoRef.current) {
      console.log("[DEBUG REMBG] Kamera utama offline. Memulai inisialisasi sensor otomatis...");
      toast.loading("Menginisialisasi sensor OBSBOT secara otomatis...", { duration: 2000 });
      
      try {
        const constraints = targetCameraId 
          ? { video: { deviceId: { exact: targetCameraId }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }
          : { video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };

        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        setLocalStream(stream);

        const videoElement = document.createElement('video');
        videoElement.srcObject = stream;
        videoElement.setAttribute("playsinline", "true");
        videoElement.muted = true;
        await videoElement.play();
        
        // Ikat instansiasi ke ref global agar dikenali oleh seluruh modul
        localVideoRef.current = videoElement;
        setIsConnected(true);
        setStatusMsg("Active");
        console.log("[DEBUG REMBG] Sensor otomatis sukses dinyalakan!");
      } catch (err) {
        console.error("[DEBUG REMBG] Gagal menyalakan sensor otomatis:", err);
        toast.error("Gagal mengakses perangkat hardware OBSBOT Tiny 3.");
        return;
      }
    }

    // 3. JALANKAN PIPELINE POLLING PENANGKAP FRAME TRANSISIONAL
    console.log("[DEBUG REMBG] Menghubungkan video stream ke Source_Buffer.");
    setRembgData(prev => ({ ...prev, isLiveActive: true }));
    addLog("Memulai stream sensor OBSBOT untuk dekoding background...", "success");
    
    if (rembgPollingRef.current) clearInterval(rembgPollingRef.current);

    rembgPollingRef.current = setInterval(async () => {
      const video = localVideoRef.current;
      if (!video || video.readyState !== video.HAVE_ENOUGH_DATA) return;

      try {
        const timestamp = Date.now();
        
        const snapCanvas = document.createElement('canvas');
        snapCanvas.width = video.videoWidth || 640;
        snapCanvas.height = video.videoHeight || 480;
        
        const snapCtx = snapCanvas.getContext('2d');
        snapCtx.drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);

        snapCanvas.toBlob((blob) => {
          if (!blob) return;

          const url = URL.createObjectURL(blob);

          if (rembgData.previewUrl && rembgData.previewUrl.startsWith("blob:")) {
            URL.revokeObjectURL(rembgData.previewUrl);
          }

          // Salurkan hasil render biner gambar langsung ke Source_Buffer layar
          setRembgData(prev => ({ 
            ...prev, 
            previewUrl: url, 
            selectedFile: new File([blob], `rembg_live_${timestamp}.jpg`, { type: "image/jpeg" }) 
          }));
        }, "image/jpeg", 0.7);

      } catch (err) {
        console.error("[DEBUG REMBG CANVAS LOOP] Gagal dekoding matriks:", err);
      }
    }, 150); 
  };
  const handleRembgSubmit = async () => {
    if (!rembgData.selectedFile) return toast.error("SOURCE_BUFFER_EMPTY: Pilih citra!");
    setRembgData(prev => ({ ...prev, loading: true }));
    
    const formData = new FormData();
    formData.append('image', rembgData.selectedFile);
    formData.append('model', rembgData.model);

    try {
      const response = await fetch(REMBG_API_URL, { method: 'POST', body: formData });
      const data = await response.json();
      if (data.status === 'success') {
        setRembgData(prev => ({
          ...prev,
          result: {
            image: `data:image/png;base64,${data.image_base64}`,
            mask: `data:image/png;base64,${data.mask_base64}`
          }
        }));
      }
    } catch (err) { toast.error("Koneksi API Gagal"); }
    finally { setRembgData(prev => ({ ...prev, loading: false })); }
  };

  const colorPresets = [
    { name: 'Transparan', value: 'transparent', class: 'bg-transparent border-white/20' },
    { name: 'Putih', value: '#ffffff', class: 'bg-white' },
    { name: 'Hitam', value: '#000000', class: 'bg-black border-white/10' },
    { name: 'Cyber Blue', value: '#00ffff', class: 'bg-[#00ffff]' },
    { name: 'Neon Pink', value: '#ff00ff', class: 'bg-[#ff00ff]' },
  ];

  const handleUserSelection = (e) => {
    const selectedId = e.target.value;
    const user = availableUsers.find(u => u.UserID.toString() === selectedId);
    
    // Reset data tracking box lama saat berganti personel
    setMatchResult(null);
    setFaceAttributes(null);

    if (user) {
      // FIX MUTLAK: Ambil user.Address (PascalCase dari API backend C++) dan simpan ke state
      setUserData({ 
        userId: user.UserID, 
        name: user.Name, 
        address: user.Address || "Jakarta, Indonesia" 
      });
      addLog(`Personel terpilih: ${user.Name} (ID: ${user.UserID})`);
    } else {
      setUserData({ userId: "", name: "", address: "" });
      setBiometricRecords([]);
    }
  };

  const drawImageToCanvas = (url, canvas) => {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = "anonymous";
      img.onload = () => {
        if (!canvas) return resolve();
        const ctx = canvas.getContext("2d");
        canvas.width = img.width;
        canvas.height = img.height;
        ctx.drawImage(img, 0, 0);
        resolve(canvas);
      };
      img.onerror = () => resolve(null);
      const sep = url.includes("?") ? "&" : "?";
      img.src = url + sep + "t=" + Date.now();
    });
  };

  const loadBiometricData = async (userId) => {
    if (!userId) {
      setBiometricRecords([]);
      return;
    }

    setIsProcessing(true);
    // Bersihkan data lama segera sebelum fetch agar UI tidak "stuck" di data lama
    setBiometricRecords([]);
    
    try {
      const res = await fetch(`${baseUrl}/api/face/facebiometric/${userId}`);
      if (res.ok) {
        const data = await res.json();
        // Filter ketat berdasarkan ID
        const filtered = Array.isArray(data) 
          ? data.filter(item => (item.UserID || item.userId || "").toString() === userId.toString()) 
          : [];
        setBiometricRecords(filtered);
      } else {
        setBiometricRecords([]);
      }
    } catch (err) {
      setBiometricRecords([]);
      console.error("Load failed:", err);
    } finally {
      setIsProcessing(false);
    }
  };

// --- STATE TAMBAHAN UNTUK INTEGRASI DUAL-STREAM STREAMING & LOCK CAPTURE ---
  const [localStream, setLocalStream] = useState(null);
  const localVideoRef = useRef(null);
  const animationFrameRef = useRef(null);
  const isCapturedRef = useRef(false); // Ref pengunci agar canvas tidak tertimpa saat berhasil capture
  const offscreenCanvasRef = useRef(null);

  // =========================================================================
  // FIX MUTLAK: Menggunakan isConnectedRef.current Untuk Membaca State Hidup
  // Menyelesaikan Masalah Aliran Stream yang Macet Total Karena Stale Closure
  // =========================================================================
  const captureCzurStream = async () => {
    // FIX CRITICAL: Mengganti !isConnected menjadi !isConnectedRef.current
    if (!isConnectedRef.current) {
      console.log("[DEBUG CAPTURE] Gagal: Status isConnectedRef bernilai false.");
      return;
    }
    if (isCapturedRef.current) {
      // Jangan jalankan tracking box jika layar sedang menampilkan foto hasil capture
      return;
    }
    if (!localVideoRef.current) {
      console.log("[DEBUG CAPTURE] Gagal: Objek localVideoRef.current belum siap di memori.");
      return;
    }

    try {
      const video = localVideoRef.current;
      
      // Buat kanvas memori virtual terisolasi untuk mengonversi frame video menjadi blob
      const processCanvas = document.createElement('canvas');
      processCanvas.width = video.videoWidth || 640;
      processCanvas.height = video.videoHeight || 480;
      
      const processCtx = processCanvas.getContext('2d');
      processCtx.drawImage(video, 0, 0, processCanvas.width, processCanvas.height);

      // Konversi hasil gambar menjadi Blob JPEG biner nyata
      const blob = await new Promise(resolve => processCanvas.toBlob(resolve, "image/jpeg", 0.7));
      if (!blob) {
        console.log("[DEBUG CAPTURE] Gagal: Konversi frame video ke Blob menghasilkan nilai null.");
        return;
      }

      console.log(`[DEBUG CAPTURE] Menembakkan POST ke backend. Ukuran Blob: ${(blob.size / 1024).toFixed(2)} KB`);

      // Bungkus ke dalam FormData menggunakan kunci "frame" sesuai standar obsbot-lightning.js
      const formData = new FormData();
      formData.append("frame", blob, "live_tracking.jpg");

      // Tembakkan POST request ke API backend lokal Anda
      const response = await fetch(`${baseUrl}/api/face/capture`, {
        method: "POST", 
        body: formData
      });

      console.log(`[DEBUG CAPTURE] Respons Backend Status: ${response.status} ${response.statusText}`);

      // 1. JIKA BACKEND BERHASIL MENDETEKSI WAJAH (HTTP 200 OK)
      if (response.ok) {
        const resultBlob = await response.blob();
        const imageUrl = URL.createObjectURL(resultBlob);
        
        console.log(`[DEBUG CAPTURE] Sukses membuat URL Object Kotak Merah: ${imageUrl}`);
        
        // Render gambar ber-boks merah SeetaFace langsung ke komponen Result Images
        setImage(imageUrl);
      } 
      // 2. JIKA SEETAFACE TIDAK MENDETEKSI WAJAH (HTTP 404 NOT FOUND)
      else if (response.status === 404) {
        console.log("[DEBUG CAPTURE] Wajah tidak terdeteksi oleh enjin SeetaFace backend.");
      }
    } catch (error) {
      console.error("[DEBUG CAPTURE CRITICAL] Terjadi kesalahan fatal pada Thread Polling:", error);
    }
  };

  const startCamera = async () => {
    if (isConnected) return;
    setIsConnected(true);
    setStatusMsg("Active");
    isCapturedRef.current = false; // Reset pengunci capture saat kamera dinyalakan
    console.log("[DEBUG CAMERA] Memulai inisialisasi hardware mediaStream...");
    addLog("Memulai sensor optik OBSBOT (Dual-Stream POST Pipeline)...", "success");

    try {
      const constraints = targetCameraId 
        ? { video: { deviceId: { exact: targetCameraId }, width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false }
        : { video: { width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false };

      const stream = await navigator.mediaDevices.getUserMedia(constraints);
      setLocalStream(stream);
      console.log("[DEBUG CAMERA] Izin getUserMedia browser disetujui.");

      const videoElement = document.createElement('video');
      videoElement.srcObject = stream;
      videoElement.setAttribute("playsinline", "true");
      videoElement.muted = true;
      await videoElement.play();
      localVideoRef.current = videoElement;
      console.log("[DEBUG CAMERA] Element video virtual berhasil memutar mediaStream.");

      // Inisialisasi awal kanvas virtual di latar belakang
      const offscreenCanvas = document.createElement('canvas');
      offscreenCanvasRef.current = offscreenCanvas;

      // Loop requestAnimationFrame untuk visualisasi internal dashboard
      const renderLoop = () => {
        if (stream.active && videoElement.readyState === videoElement.HAVE_ENOUGH_DATA) {
          const canvas = cameraCanvasRef.current;
          if (canvas) {
            const ctx = canvas.getContext('2d');
            
            // Menggambar video mentah ke Tracking Matrix Canvas selama belum di-capture
            if (!isCapturedRef.current) {
              canvas.width = videoElement.videoWidth;
              canvas.height = videoElement.videoHeight;
              ctx.drawImage(videoElement, 0, 0, canvas.width, canvas.height);
            }
          }

          // Kirim data streaming ke pratinjau global sidebar kiri (Visual_Output_Buffer)
          const sideCanvas = document.createElement('canvas');
          sideCanvas.width = videoElement.videoWidth;
          sideCanvas.height = videoElement.videoHeight;
          sideCanvas.getContext('2d').drawImage(videoElement, 0, 0, sideCanvas.width, sideCanvas.height);
          
          const frameData = sideCanvas.toDataURL("image/jpeg", 0.6);
          window.dispatchEvent(new CustomEvent('terminal:update-preview', { 
            detail: frameData 
          }));
        }
        
        if (stream.active) {
          animationFrameRef.current = requestAnimationFrame(renderLoop);
        }
      };
      animationFrameRef.current = requestAnimationFrame(renderLoop);
      console.log("[DEBUG CAMERA] Animasi renderLoop Visual_Output_Buffer berjalan.");

      // Mengaktifkan interval polling POST dengan pemisahan thread independen
      pollingRef.current = setInterval(() => {
        captureCzurStream();
      }, 120); 
      console.log("[DEBUG CAMERA] Interval Polling Thread diaktifkan (Setiap 120ms).");

    } catch (err) {
      console.error("[DEBUG CAMERA ERROR] Gagal menyambungkan aliran kamera:", err);
      addLog(`[ERROR] Gagal akses sensor OBSBOT: ${err.message}`, "error");
      setIsConnected(false);
      setStatusMsg("Error");
    }
  };

  const stopCamera = () => {
    console.log("[DEBUG CAMERA] Menonaktifkan seluruh pipeline aliran sensor...");
    if (pollingRef.current) {
      clearInterval(pollingRef.current);
      pollingRef.current = null;
    }

    if (animationFrameRef.current) {
      cancelAnimationFrame(animationFrameRef.current);
      animationFrameRef.current = null;
    }

    if (localStream) {
      localStream.getTracks().forEach(track => track.stop());
      setLocalStream(null);
    }

    if (localVideoRef.current) {
      localVideoRef.current.srcObject = null;
      localVideoRef.current = null;
    }

    offscreenCanvasRef.current = null;
    isCapturedRef.current = false;
    setIsConnected(false);
    setStatusMsg("Standby");
    setImage(null); // Bersihkan buffer streaming boks merah
    addLog("Sensor optik OBSBOT dinonaktifkan.", "info");
    
    window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: null }));
    console.log("[DEBUG CAMERA] Seluruh thread dibersihkan. Status: Standby.");
  };

  const takePhoto = async () => {
    if (!isConnected || !localVideoRef.current) {
      toast.error("Sensor belum aktif!");
      return;
    }

    if (!cameraCanvasRef.current) {
      toast.error("Wadah tracking canvas tidak ditemukan!");
      return;
    }

    const loadingToast = toast.loading("Mengambil snapshot & memproses pemisahan latar belakang...");
    addLog("MANUAL CAPTURE: Mengamankan frame untuk proses segmentasi...", "info");
    console.log("[DEBUG CAPTURE MANUAL] Memulai request segmentasi background...");

    try {
      const video = localVideoRef.current;
      const canvas = cameraCanvasRef.current;
      
      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = video.videoWidth;
      snapCanvas.height = video.videoHeight;
      const snapCtx = snapCanvas.getContext('2d');
      snapCtx.drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);

      const blob = await new Promise(resolve => snapCanvas.toBlob(resolve, "image/jpeg", 0.9));
      if (!blob) {
        toast.dismiss(loadingToast);
        return;
      }

      const formData = new FormData();
      formData.append("frame", blob, `snapshot_${Date.now()}.jpg`);

      const trackRes = await fetch(`${baseUrl}/api/face/tracking`, {
        method: "POST",
        body: formData
      });

      if (trackRes.ok) {
        const processedBlob = await trackRes.blob();
        const imgUrl = URL.createObjectURL(processedBlob);
        
        // Kunci ref pengunci gambar agar loop video tidak menimpa kanvas lagi!
        isCapturedRef.current = true;
        console.log("[DEBUG CAPTURE MANUAL] Hasil segmentasi diterima. Mengunci render video mentah.");

        const ctx = canvas.getContext("2d");
        const img = new Image();
        
        img.onload = () => {
          canvas.width = img.width;
          canvas.height = img.height;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          
          URL.revokeObjectURL(imgUrl); 
          toast.success("Gambar tanpa background berhasil ditampilkan di Canvas!", { id: loadingToast });
          addLog("MANUAL CAPTURE SUCCESS: Hasil segmentasi mendarat di Matrix Canvas.", "success");
        };
        img.src = imgUrl;

      } else {
        toast.error("Gagal melakukan pemisahan latar belakang wajah dari server.", { id: loadingToast });
        addLog("Segmentasi gagal: Server mengembalikan respon tidak valid.", "error");
      }
    } catch (err) {
      console.error("[DEBUG CAPTURE MANUAL ERROR] Gagal eksekusi:", err);
      toast.error("Terjadi kesalahan sambungan API.", { id: loadingToast });
    }
  };

  // =========================================================================
  // FIX FINAL & MUTLAK: Bypass Registrasi, Langsung POST Tunggal ke /api/face/enroll
  // Data Payload Berdasarkan Personel yang Dipilih (Selected) di SelectBox
  // =========================================================================
  const handleEnrollAction = async () => {
    if (!isConnected || isProcessing) return;
    
    // Validasi input data personil aktif dari selectbox
    if (!userData.userId || !userData.name) {
      toast.error("Silakan pilih personel terlebih dahulu!");
      addLog("Pendaftaran dibatalkan: Personel belum dipilih.", "error");
      return;
    }

    if (!localVideoRef.current) {
      toast.error("Aliran sensor video belum siap!");
      return;
    }

    const loadingToast = toast.loading(`Mendaftarkan biometrik wajah ${userData.name}...`);
    setIsProcessing(true);
    addLog(`ENROLLMENT SEQUENCE: Memulai ekstraksi wajah langsung ke enjin biometrik (UID: ${userData.userId})...`, "info");

    try {
      const video = localVideoRef.current;
      const ts = Date.now();

      // Ekstrak snapshot biner JPEG resolusi tinggi langsung dari element video virtual hidup di memori
      const canvasPendaftaran = document.createElement("canvas");
      canvasPendaftaran.width = video.videoWidth || 1280;
      canvasPendaftaran.height = video.videoHeight || 720;
      
      const ctx = canvasPendaftaran.getContext("2d");
      ctx.drawImage(video, 0, 0, canvasPendaftaran.width, canvasPendaftaran.height);

      const blob = await new Promise(res => canvasPendaftaran.toBlob(res, "image/jpeg", 0.95));
      if (!blob) {
        toast.dismiss(loadingToast);
        setIsProcessing(false);
        return;
      }

      // -----------------------------------------------------------------------
      // LANGSUNG KE TAHAP ENROLL (Membawa file biner 'frame' & text 'userId')
      // FIX SINKRONISASI PAYLOAD KUNCI: frame (binary), userId (string)
      // -----------------------------------------------------------------------
      const enrollForm = new FormData();
      enrollForm.append("frame", blob, `enroll_${userData.userId}_${ts}.jpg`);
      enrollForm.append("userId", userData.userId.toString()); // Diambil dari data selectbox aktif

      console.log(`[DEBUG ENROLL DIRECT] Menembakkan payload ke /api/face/enroll untuk UID: ${userData.userId}`);
      
      const enrollRes = await fetch(`${baseUrl}/api/face/enroll`, {
        method: "POST",
        body: enrollForm
      });

      console.log(`[DEBUG ENROLL DIRECT] Respons Server Status: ${enrollRes.status} ${enrollRes.statusText}`);

      if (enrollRes.ok) {
        const json = await enrollRes.json();
        
        // Render respon hasil analisis atribut wajah ke papan terminal jika dikembalikan
        if (json) {
          setFaceAttributes(json.Faces && json.Faces.length > 0 ? json.Faces[0] : null);
        }

        toast.success(`Biometrik wajah ${userData.name} berhasil terdaftar!`, { id: loadingToast });
        addLog(`Pendaftaran SUKSES untuk UID ${userData.userId} langsung ke Enjin Enroll.`, "success");
        
        // SINKRONISASI DATATABLE: Reload list rekor biometric di tabel bawah secara instan
        if (typeof loadBiometricData === "function") {
          await loadBiometricData(userData.userId.toString());
        }
      } else {
        toast.error("Pendaftaran wajah ditolak oleh enjin biometrik backend.", { id: loadingToast });
        addLog("Pendaftaran gagal: Server menolak frame biner /api/face/enroll.", "error");
      }

    } catch (err) {
      console.error("[DEBUG ENROLL CRITICAL] Gagal eksekusi pipeline bypass:", err);
      toast.error(`Terjadi kesalahan sambungan API: ${err.message}`, { id: loadingToast });
      addLog(`Pendaftaran ralat: ${err.message}`, "error");
    } finally {
      setIsProcessing(false);
    }
  };

  // =========================================================================
  // FIX MUTLAK & TELITI: Memfungsikan Fitur Matching Sesuai scripts_match.js
  // Mengambil Frame Segar Langsung Dari Video Memory Untuk Proses Verifikasi Wajah
  // =========================================================================
  const handleMatchAction = async () => {
    if (!isConnected || isProcessing || !localVideoRef.current) {
      toast.error("Sensor belum aktif atau aliran video belum siap!");
      return;
    }

    const loadingToast = toast.loading("Sedang memindai dan mencocokkan biometrik wajah...");
    setIsProcessing(true);
    setMatchResult(null);
    setFaceAttributes(null);
    addLog("Memulai identifikasi subjek via live frame selection...", "info");

    try {
      const video = localVideoRef.current;
      const ts = Date.now();

      // 1. Ambil snapshot biner langsung dari video stream yang sedang berjalan
      const snapCanvas = document.createElement('canvas');
      snapCanvas.width = video.videoWidth || 1280;
      snapCanvas.height = video.videoHeight || 720;
      const snapCtx = snapCanvas.getContext('2d');
      snapCtx.drawImage(video, 0, 0, snapCanvas.width, snapCanvas.height);

      const blob = await new Promise(resolve => snapCanvas.toBlob(resolve, "image/jpeg", 0.9));
      if (!blob) {
        toast.dismiss(loadingToast);
        setIsProcessing(false);
        return;
      }

      // Bungkus data biner sesuai ekspektasi parameter FormData backend C++
      const formData = new FormData();
      formData.append("frame", blob, `match_request_${ts}.jpg`);

      console.log("[DEBUG MATCH] Menembakkan data live frame ke /api/face/Face_match...");
      
      // 2. Tembakkan POST Request Pencocokan Wajah Utama
      const matchRes = await fetch(`${baseUrl}/api/face/Face_match`, {
        method: "POST",
        body: formData
      });

      if (!matchRes.ok) {
        toast.error("Identifikasi gagal: Subjek tidak dikenal.", { id: loadingToast });
        addLog("Identifikasi gagal: Subjek tidak dikenal atau di luar jangkauan database.", "error");
        setIsProcessing(false);
        return;
      }

      const matchData = await matchRes.json();
      console.log("[DEBUG MATCH] Respons Sukses 200 OK. Data Terurai:", matchData);

      // 3. Ambil data segmentasi wajah (Hapus Background) & Gambar ke Tracking Matrix Canvas
      const trackRes = await fetch(`${baseUrl}/api/face/tracking`, { 
        method: "POST", 
        body: formData 
      });

      if (trackRes.ok && cameraCanvasRef.current) {
        const processedBlob = await trackRes.blob();
        const imgUrl = URL.createObjectURL(processedBlob);
        
        // Kunci loop render agar matrix canvas menampilkan potret hasil identifikasi statis
        isCapturedRef.current = true;

        const canvas = cameraCanvasRef.current;
        const ctx = canvas.getContext("2d");
        const img = new Image();
        
        img.onload = () => {
          canvas.width = img.width;
          canvas.height = img.height;
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0);
          URL.revokeObjectURL(imgUrl); // Bersihkan pointer memori blob
        };
        img.src = imgUrl;

        // Kirim preview visual ke visual buffer sidebar kiri jika diperlukan
        window.dispatchEvent(new CustomEvent('terminal:update-preview', { detail: imgUrl }));
      }

      // 4. Ambil data Atribut Analisis (Mask, Gender, Age, Spoof) dari server backend
      const attrRes = await fetch(`${baseUrl}/api/face/attributes`, { 
        method: "POST", 
        body: formData 
      });
      
      if (attrRes.ok) {
        const attrJson = await attrRes.json();
        if (attrJson && attrJson.FaceCount > 0) {
          setFaceAttributes(attrJson.Faces[0]);
        }
      }

      // 5. Masukkan hasil pencocokan sukses ke dalam State View Dashboard
      setMatchResult({
        userId: matchData.UserID || matchData.userId,
        name: matchData.Name || matchData.name,
        address: matchData.Address || matchData.address || "DKI Jakarta, Indonesia",
        status: "AUTHORIZED",
        timestamp: new Date().toLocaleString()
      });

      toast.success(`Akses Diterima: ${matchData.Name || matchData.name}`, { id: loadingToast });
      addLog(`Subjek teridentifikasi: ${matchData.Name || matchData.name}. Akses AUTHORIZED.`, "success");

    } catch (err) {
      console.error("[DEBUG MATCH CRITICAL] Gagal memproses data verifikasi:", err);
      toast.error("Terjadi ralat koneksi server backend.", { id: loadingToast });
      addLog("Kesalahan pemrosesan internal atau CORS pada pipeline matching.", "error");
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDelete = async (uid) => {
    if (!confirm("Hapus rekaman biometrik wajah ini?")) return;
    try {
      const res = await fetch(`${baseUrl}/api/face/del_face/${uid}`, { method: "DELETE" });
      if (res.ok) {
        addLog("Data biometrik dihapus.", "success");
        loadBiometricData(userData.userId);
      }
    } catch (err) {
      addLog("Gagal menghapus data.", "error");
    }
  };

  // --- KONTROLLER STRATEGIS: DRIVER KENDALI SMART LIGHTNING (WEB SERIAL ARDUINO) ---
  const loadPairedPorts = async () => {
    try {
      const ports = await navigator.serial.getPorts();
      setPairedPorts(ports);
      if (ports.length > 0) setSelectedPortIndex(0);
    } catch (err) {
      console.error('Gagal memuat port serial terpasang:', err);
    }
  };

  const handleDeviceDisconnect = () => {
    addSerialLog('SISTEM', 'Koneksi sirkuit terputus dari USB Port!', 'warn');
    disconnectSerial();
  };

  const addSerialLog = (tag, message, type = 'info') => {
    const time = new Date().toLocaleTimeString();
    setSerialLogs(prev => [...prev, { time, tag, message, type }]);
  };

  const connectSerial = async () => {
    let targetPort = null;
    if (selectedPortIndex !== -1 && pairedPorts[selectedPortIndex]) {
      targetPort = pairedPorts[selectedPortIndex];
    } else {
      try {
        targetPort = await navigator.serial.requestPort();
      } catch (err) {
        addSerialLog('SISTEM', 'Batal mendeteksi port: ' + err.message, 'warn');
        return;
      }
    }
    if (!targetPort) return;
    
    try {
      addSerialLog('SISTEM', `Membuka port COM dengan Baud Rate ${baudRate}...`, 'info');
      await targetPort.open({ baudRate: parseInt(baudRate) });
      setSerialPort(targetPort);
      setIsSerialConnected(true);
      toast.success("Berhasil tersambung ke sirkuit Arduino!");
      addSerialLog('SISTEM', `Berhasil terkoneksi ke sirkuit Arduino!`, 'success');

      keepReadingRef.current = true;
      startReading(targetPort);
    } catch (err) {
      addSerialLog('SISTEM', 'Gagal membuka port serial: ' + err.message, 'error');
    }
  };

  const startReading = async (activePort) => {
    while (activePort.readable && keepReadingRef.current) {
      try {
        const reader = activePort.readable.getReader();
        readerRef.current = reader;
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) {
            const chunk = decoder.decode(value);
            buffer += chunk;
            if (buffer.includes('\n')) {
              const lines = buffer.split('\n');
              buffer = lines.pop(); 
              lines.forEach(line => {
                const cleanLine = line.trim();
                if (cleanLine) {
                  addSerialLog('ARDUINO', cleanLine, 'receive');
                  // Sinkronisasi status visual LED dari umpan balik balik data nyata Arduino
                  if (cleanLine.includes("LED1_ON")) setLed1(true);
                  if (cleanLine.includes("LED1_OFF")) setLed1(false);
                  if (cleanLine.includes("LED2_ON")) setLed2(true);
                  if (cleanLine.includes("LED2_OFF")) setLed2(false);
                  if (cleanLine.includes("LED3_ON")) setLed3(true);
                  if (cleanLine.includes("LED3_OFF")) setLed3(false);
                }
              });
            }
          }
        }
      } catch (err) {
        if (keepReadingRef.current) console.error("RX Thread Polling Error:", err);
      }
      await new Promise(r => setTimeout(r, 100));
    }
  };

  const sendSerialCommand = async (commandChar) => {
    const commandMap = {
      '1': 'NYALA SEMUA', '2': 'MATI SEMUA',
      '3': 'NYALAKAN LED 1', '4': 'MATIKAN LED 1',
      '5': 'NYALAKAN LED 2', '6': 'MATIKAN LED 2',
      '7': 'NYALAKAN LED 3', '8': 'MATIKAN LED 3'
    };
    const desc = commandMap[commandChar] || `Karakter '${commandChar}'`;

    if (!isSerialConnected) {
      addSerialLog('SIMULASI', `Mengirim ke simulator local: "${commandChar}" (${desc})`, 'transmit');
      simulateLocalLed(commandChar);
      return;
    }

    try {
      if (serialPort && serialPort.writable) {
        const encoder = new TextEncoder();
        const writer = serialPort.writable.getWriter();
        writerRef.current = writer;
        await writer.write(encoder.encode(commandChar));
        addSerialLog('SERIAL TX', `Mengirim "${commandChar}" -> ${desc}`, 'transmit');
        simulateLocalLed(commandChar);
        writer.releaseLock();
        writerRef.current = null;
      }
    } catch (err) {
      addSerialLog('ERROR TX', 'Gagal melakukan write instruksi: ' + err.message, 'error');
    }
  };

  const simulateLocalLed = (cmd) => {
    switch (cmd) {
      case '1': setLed1(true); setLed2(true); setLed3(true); break;
      case '2': setLed1(false); setLed2(false); setLed3(false); break;
      case '3': setLed1(true); break; case '4': setLed1(false); break;
      case '5': setLed2(true); break; case '6': setLed2(false); break;
      case '7': setLed3(true); break; case '8': setLed3(false); break;
      default: break;
    }
  };

  const disconnectSerial = async () => {
    keepReadingRef.current = false;
    if (readerRef.current) {
      try { await readerRef.current.cancel(); } catch (e) {}
    }
    if (serialPort) {
      try { await serialPort.close(); } catch (e) {}
    }
    setSerialPort(null);
    setIsSerialConnected(false);
    addSerialLog('SISTEM', 'Port COM berhasil ditutup secara normal.', 'info');
  };

  const requestNewPort = async () => {
    try {
      const newPort = await navigator.serial.requestPort();
      await loadPairedPorts();
      addSerialLog('SISTEM', 'Port baru berhasil dipasangkan!', 'success');
    } catch (err) {
      addSerialLog('SISTEM', `Batal request port: ${err.message}`, 'warn');
    }
  };

  return (
    <div className="w-full h-full p-4 flex flex-col gap-4 overflow-hidden bg-black/40 font-mono text-left">
      <Toaster />
{/* =========================================================================
          KONDISI TAB PERBAIKAN: INTERFAS INTEGRASI SMART LIGHTNING CONTROL ARDUINO PANEL
      ========================================================================= */}
      {activeTab === 'face_lightning' ? (
        <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-6 overflow-auto custom-scrollbar p-1 animate-in fade-in duration-300">
          
          {/* PANEL KONTROL KIRI (7 COLS) */}
          <div className="lg:col-span-7 flex flex-col gap-6">
            
            {/* SETUP PORT */}
            <div className="bg-zinc-900/80 border-2 border-[#00ffff]/20 p-5 rounded-sm space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2">
                <h2 className="text-sm font-black text-white uppercase tracking-widest flex items-center gap-2">
                  <span className="text-[#00ffff]">01.</span> Pengaturan Serial COM Port
                </h2>
                <span className="text-xs text-zinc-500 font-mono">Baud Rate: {baudRate} bps</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] text-zinc-400 font-black uppercase">Pilih Port Terdeteksi</label>
                  <select disabled={isSerialConnected} value={selectedPortIndex} onChange={(e) => setSelectedPortIndex(parseInt(e.target.value))} className="bg-black border border-zinc-800 rounded-sm px-3 py-2 text-xs text-zinc-300 focus:outline-none focus:border-[#00ffff]/40 w-full outline-none">
                    {pairedPorts.length === 0 ? (
                      <option value="-1">Tidak ada port terpasang</option>
                    ) : (
                      pairedPorts.map((p, idx) => <option key={idx} value={idx}>Port USB {idx + 1} (COM Device)</option>)
                    )}
                  </select>
                </div>

                <div className="flex flex-col gap-1.5">
                  <label className="text-[10px] text-zinc-400 font-black uppercase">Baud Rate</label>
                  <select disabled={isSerialConnected} value={baudRate} onChange={(e) => setBaudRate(parseInt(e.target.value))} className="bg-black border border-zinc-800 rounded-sm px-3 py-2 text-xs text-zinc-300 focus:outline-none focus:border-[#00ffff]/40 w-full outline-none font-mono">
                    <option value="4800">4800</option>
                    <option value="9600">9600 (Rekomendasi)</option>
                    <option value="115200">115200</option>
                  </select>
                </div>

                <button onClick={isSerialConnected ? disconnectSerial : connectSerial} className={`w-full py-2 border-2 text-xs font-black uppercase tracking-wider rounded-sm transition-all ${isSerialConnected ? 'border-red-500 text-red-500 bg-red-500/10' : 'border-emerald-500 text-emerald-400 bg-emerald-500/10'}`}>
                  {isSerialConnected ? 'PUTUSKAN' : 'KONEKSIKAN'}
                </button>
              </div>

              <div className="pt-3 border-t border-zinc-800 flex justify-between items-center gap-2">
                <span className="text-[11px] text-zinc-500">Tidak melihat sirkuit Arduino? Klik cari di bawah untuk memasangkannya.</span>
                <button onClick={requestNewPort} disabled={isSerialConnected} className="text-[10px] bg-zinc-800 text-zinc-300 border border-zinc-700 px-3 py-1 rounded-sm uppercase font-bold">Cari Port</button>
              </div>
            </div>

            {/* INSTANT CONTROLS HARWARE MATRIKS */}
            <div className="bg-zinc-900/80 border-2 border-[#00ffff]/20 p-5 rounded-sm flex-1 flex flex-col justify-between relative">
              <div>
                <div className="flex items-center justify-between border-b border-zinc-800 pb-3 mb-4">
                  <h2 className="text-sm font-black text-white uppercase tracking-widest flex items-center gap-2">
                    <span className="text-[#00ffff]">02.</span> Panel Kendali LED Arduino
                  </h2>
                  <span className={`px-2.5 py-0.5 rounded text-[9px] font-black tracking-wide border ${isSerialConnected ? 'bg-emerald-950/60 text-emerald-400 border-emerald-900' : 'bg-amber-950/60 text-amber-400 border-amber-900'}`}>
                    {isSerialConnected ? 'HARDWARE FISIK AKTIF' : 'MODE SIMULASI'}
                  </span>
                </div>

                <div className="mb-6">
                  <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block mb-2">Fungsi Global</span>
                  <div className="grid grid-cols-2 gap-4">
                    <button onClick={() => sendSerialCommand('1')} className="bg-gradient-to-br from-emerald-600 to-teal-700 p-3 rounded-sm font-black text-white flex flex-col items-center justify-center gap-0.5">
                      <span className="text-sm flex items-center gap-1.5">NYALA SEMUA <span className="bg-white/20 text-[10px] px-1 font-mono rounded">1</span></span>
                    </button>
                    <button onClick={() => sendSerialCommand('2')} className="bg-gradient-to-br from-red-600 to-rose-700 p-3 rounded-sm font-black text-white flex flex-col items-center justify-center gap-0.5">
                      <span className="text-sm flex items-center gap-1.5">MATI SEMUA <span className="bg-white/20 text-[10px] px-1 font-mono rounded">2</span></span>
                    </button>
                  </div>
                </div>

                <div className="space-y-4">
                  <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest block">Kontrol Per Pin LED</span>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    
                    {/* LED 1 CONTROL - PIN A0 */}
                    <div className="border border-zinc-800 bg-black/40 p-3 rounded-sm flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${led1 ? 'bg-red-500 animate-pulse shadow-[0_0_8px_#ef4444]' : 'bg-zinc-800'}`} />
                          <span className="text-xs font-bold text-zinc-300">LED 1 (Pin A0)</span>
                        </div>
                        <span className="text-[10px] text-zinc-500 font-mono">Merah</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => sendSerialCommand('3')} className="bg-zinc-800 hover:bg-zinc-700 text-emerald-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Nyala 3</button>
                        <button onClick={() => sendSerialCommand('4')} className="bg-zinc-800 hover:bg-zinc-700 text-rose-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Mati 4</button>
                      </div>
                    </div>

                    {/* LED 2 CONTROL - PIN A1 */}
                    <div className="border border-zinc-800 bg-black/40 p-3 rounded-sm flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${led2 ? 'bg-amber-400 animate-pulse shadow-[0_0_8px_#fbbf24]' : 'bg-zinc-800'}`} />
                          <span className="text-xs font-bold text-zinc-300">LED 2 (Pin A1)</span>
                        </div>
                        <span className="text-[10px] text-zinc-500 font-mono">Kuning</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => sendSerialCommand('5')} className="bg-zinc-800 hover:bg-zinc-700 text-emerald-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Nyala 5</button>
                        <button onClick={() => sendSerialCommand('6')} className="bg-zinc-800 hover:bg-zinc-700 text-rose-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Mati 6</button>
                      </div>
                    </div>

                    {/* LED 3 CONTROL - PIN A2 */}
                    <div className="border border-zinc-800 bg-black/40 p-3 rounded-sm flex flex-col gap-3">
                      <div className="flex items-center justify-between">
                        <div className="flex items-center gap-2">
                          <span className={`w-2.5 h-2.5 rounded-full ${led3 ? 'bg-blue-500 animate-pulse shadow-[0_0_8px_#3b82f6]' : 'bg-zinc-800'}`} />
                          <span className="text-xs font-bold text-zinc-300">LED 3 (Pin A2)</span>
                        </div>
                        <span className="text-[10px] text-zinc-500 font-mono">Biru</span>
                      </div>
                      <div className="grid grid-cols-2 gap-2">
                        <button onClick={() => sendSerialCommand('7')} className="bg-zinc-800 hover:bg-zinc-700 text-emerald-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Nyala 7</button>
                        <button onClick={() => sendSerialCommand('8')} className="bg-zinc-800 hover:bg-zinc-700 text-rose-400 text-[11px] py-1 px-1 rounded-sm font-semibold transition-colors">Mati 8</button>
                      </div>
                    </div>

                  </div>
                </div>
              </div>

              <div className="mt-6 p-3 bg-black/40 border border-zinc-800 rounded-sm text-xs text-zinc-400 flex items-start gap-2.5">
                <div>
                  <strong className="text-zinc-200 block mb-1">Saran Pengujian:</strong>
                  Setiap interaksi tombol akan mentransmisikan 1 karakter instruksi biner serial ke mikrokontroler Arduino. Sinyal feedback dari serial monitor akan diterima kembali dan disinkronkan langsung ke layar terminal log kanan.
                </div>
              </div>
            </div>

            {/* RIGHT COLUMN: SIMULATOR & LIVE LOGS (5 COLS) */}
            <div className="lg:col-span-5 flex flex-col gap-6">
              
              {/* ARDUINO PCB SIRKUIT SIMULATOR */}
              <div className="bg-zinc-900/80 border-2 border-[#00ffff]/20 p-5 rounded-sm flex flex-col items-center">
                <h2 className="text-xs font-black text-zinc-400 self-start uppercase tracking-widest mb-4 flex items-center gap-2">
                  <span className="text-[#00ffff]">03.</span> Visual Simulasi Sirkuit Aktif
                </h2>
                
                <div className="relative bg-zinc-950 w-full max-w-[340px] aspect-[4/3] rounded-sm border-2 border-zinc-800 p-4 shadow-inner flex flex-col justify-between overflow-hidden">
                  <div className="relative bg-emerald-900 border border-emerald-800 rounded-sm p-3 w-full h-full flex flex-col justify-between shadow-2xl">
                    <div className="flex justify-between items-start">
                      <div className="flex gap-1">
                        <div className="w-2.5 h-6 bg-zinc-700 rounded-b-sm border border-zinc-600 flex flex-col justify-end items-center text-[5px] text-white font-mono font-bold pb-0.5">USB</div>
                        <div className="w-3 h-3 bg-red-600 border border-red-500 rounded-sm flex items-center justify-center text-[5px] text-white font-bold">RST</div>
                      </div>
                      <div className="flex gap-0.5 bg-slate-950 p-0.5 rounded border border-zinc-800">
                        {Array.from({ length: 8 }).map((_, i) => <span key={i} className="w-1.5 h-1.5 bg-zinc-800 border border-zinc-600 block rounded-full" />)}
                      </div>
                    </div>

                    <div className="flex justify-center my-1">
                      <div className="bg-zinc-950 border border-zinc-800 px-6 py-2 rounded-sm flex items-center justify-between shadow-lg relative">
                        <span className="text-[7px] text-zinc-500 font-mono tracking-widest font-bold">ATMEGA328P</span>
                      </div>
                    </div>

                    <div className="flex justify-between items-end mt-auto">
                      <div className="flex flex-col gap-0.5">
                        <span className="text-[7px] text-emerald-200 font-mono font-semibold">POWER IN</span>
                        <div className="flex gap-1 font-mono text-[7px] text-emerald-300">
                          <span className="bg-emerald-950 px-1 border border-emerald-800 rounded-sm">A0</span>
                          <span className="bg-emerald-950 px-1 border border-emerald-800 rounded-sm">A1</span>
                          <span className="bg-emerald-950 px-1 border border-emerald-800 rounded-sm">A2</span>
                        </div>
                      </div>

                      <div className="flex gap-6 pr-4 pb-2 z-10">
                        {/* LED 1 - RED */}
                        <div className="flex flex-col items-center gap-1.5">
                          <div className="relative">
                            {led1 && <div className="absolute -inset-2 bg-red-500/40 rounded-full blur-md animate-pulse" />}
                            <div className={`w-6 h-6 rounded-t-full border-t border-white/20 flex items-center justify-center transition-all duration-300 ${led1 ? 'bg-red-500 shadow-[0_0_12px_#ef4444] scale-110' : 'bg-zinc-700'}`}>
                              <div className="w-1 h-1 bg-white/40 rounded-full" />
                            </div>
                          </div>
                          <span className="text-[8px] font-bold text-emerald-200 font-mono bg-zinc-950 px-1 rounded-sm">A0</span>
                        </div>

                        {/* LED 2 - YELLOW */}
                        <div className="flex flex-col items-center gap-1.5">
                          <div className="relative">
                            {led2 && <div className="absolute -inset-2 bg-amber-400/40 rounded-full blur-md animate-pulse" />}
                            <div className={`w-6 h-6 rounded-t-full border-t border-white/20 flex items-center justify-center transition-all duration-300 ${led2 ? 'bg-amber-400 shadow-[0_0_12px_#fbbf24] scale-110' : 'bg-zinc-700'}`}>
                              <div className="w-1 h-1 bg-white/40 rounded-full" />
                            </div>
                          </div>
                          <span className="text-[8px] font-bold text-emerald-200 font-mono bg-zinc-950 px-1 rounded-sm">A1</span>
                        </div>

                        {/* LED 3 - BLUE */}
                        <div className="flex flex-col items-center gap-1.5">
                          <div className="relative">
                            {led3 && <div className="absolute -inset-2 bg-blue-500/40 rounded-full blur-md animate-pulse" />}
                            <div className={`w-6 h-6 rounded-t-full border-t border-white/20 flex items-center justify-center transition-all duration-300 ${led3 ? 'bg-blue-500 shadow-[0_0_12px_#3b82f6] scale-110' : 'bg-zinc-700'}`}>
                              <div className="w-1 h-1 bg-white/40 rounded-full" />
                            </div>
                          </div>
                          <span className="text-[8px] font-bold text-emerald-200 font-mono bg-zinc-950 px-1 rounded-sm">A2</span>
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            </div>

            {/* LOG TERMINAL SERIAL MONITOR */}
            <div className="bg-zinc-900/80 border-2 border-[#00ffff]/20 p-4 rounded-sm flex-1 flex flex-col">
              <div className="flex items-center justify-between border-b border-zinc-800 pb-2 mb-3">
                <h3 className="text-xs font-bold font-mono text-zinc-300 flex items-center gap-1.5">
                  <TerminalIcon size={14} className="text-[#00ffff]" /> SERIAL TERMINAL LOGS
                </h3>
                <div className="flex gap-2">
                  <button onClick={() => setAutoScroll(!autoScroll)} className={`text-[9px] font-bold px-2 py-0.5 border rounded-sm ${autoScroll ? 'border-[#00ffff]/40 text-[#00ffff] bg-black' : 'border-zinc-800 text-zinc-600 bg-black'}`}>Auto-Scroll</button>
                  <button onClick={() => setSerialLogs([])} className="text-[9px] font-bold border border-zinc-800 text-zinc-400 px-2 py-0.5 rounded-sm bg-black">Clear</button>
                </div>
              </div>

              <div className="flex-1 bg-black rounded-sm p-3 font-mono text-xs overflow-y-auto max-h-[180px] min-h-[140px] border border-zinc-900 flex flex-col gap-1">
                {serialLogs.length === 0 ? (
                  <div className="text-zinc-700 text-center py-6 text-[11px]">-- Belum ada aktivitas serial --</div>
                ) : (
                  serialLogs.map((log, index) => {
                    let badgeColor = log.type === 'error' ? 'text-red-400' : log.type === 'success' ? 'text-emerald-400' : log.type === 'transmit' ? 'text-blue-400' : log.type === 'receive' ? 'text-purple-400' : 'text-zinc-400';
                    return (
                      <div key={index} className={`flex items-start gap-2 py-0.5 text-[11px] border-b border-zinc-900/10 ${badgeColor}`}>
                        <span className="text-zinc-600 text-[10px] shrink-0">{log.time}</span>
                        <span className="font-bold shrink-0">[{log.tag}]</span>
                        <span className="whitespace-pre-wrap break-all flex-1">{log.message}</span>
                      </div>
                    );
                  })
                )}
                <div ref={terminalEndRef} />
              </div>
            </div>

          </div>
        </div>
      ) : activeTab === 'face_rembg' ? (
        <div className="flex-1 flex flex-col gap-6 overflow-auto custom-scrollbar p-2 animate-in fade-in duration-500">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            
            {/* PANEL INPUT */}
            <div className="bg-zinc-900/80 border-2 border-[#00ffff]/20 p-5 rounded-sm space-y-4">
              <div className="flex justify-between items-center">
                <span className="text-[#00ffff] font-black uppercase tracking-widest flex items-center gap-2">
                  <ImageIcon size={18} /> Source_Buffer
                </span>
                <div className="flex bg-black p-1 rounded-sm border border-[#00ffff]/20">
                  <button onClick={() => { stopCamera(); setRembgData(p => ({...p, inputMode: 'upload'})); }} className={`px-4 py-1 text-[10px] font-bold uppercase transition-all ${rembgData.inputMode === 'upload' ? 'bg-[#00ffff] text-black' : 'text-zinc-500'}`}>File</button>
                  <button onClick={() => setRembgData(p => ({...p, inputMode: 'live'}))} className={`px-4 py-1 text-[10px] font-bold uppercase transition-all ${rembgData.inputMode === 'live' ? 'bg-[#00ffff] text-black' : 'text-zinc-500'}`}>Sensor</button>
                </div>
              </div>

              {rembgData.inputMode === 'upload' ? (
                <div className="aspect-video border-2 border-dashed border-[#00ffff]/10 bg-black/40 flex items-center justify-center cursor-pointer" onClick={() => document.getElementById('rembg-file').click()}>
                  {rembgData.previewUrl ? <img src={rembgData.previewUrl} className="h-full w-full object-contain" /> : <div className="text-center opacity-30"><Upload size={40} className="mx-auto mb-2" /><span className="text-xs uppercase">Unggah Citra</span></div>}
                </div>
              ) : (
                <div className="aspect-video bg-black border-2 border-[#00ffff]/20 relative flex items-center justify-center overflow-hidden">
                  {rembgData.isLiveActive ? (
                    <img src={rembgData.previewUrl} className="h-full w-full object-contain scale-x-[-1]" alt="Live Stream" />
                  ) : (
                    <div className="text-center text-zinc-800">
                      <VideoOff size={40} className="mx-auto" />
                      <span className="text-[10px] font-black">SENSOR_OFFLINE</span>
                    </div>
                  )}
                  <button 
                    onClick={() => rembgData.isLiveActive ? stopCamera() : toggleRembgCamera()} 
                    className={`absolute bottom-4 px-6 py-2 border-2 text-[10px] font-black uppercase transition-all ${rembgData.isLiveActive ? 'border-rose-500 text-rose-500 bg-black/80' : 'border-emerald-500 text-emerald-400 bg-black/80'}`}
                  >
                    {rembgData.isLiveActive ? 'Stop Stream' : 'Start Stream'}
                  </button>
                </div>
              )}
              <input id="rembg-file" type="file" hidden accept="image/*" onChange={(e) => {
                const file = e.target.files[0];
                if(file) setRembgData(p => ({...p, previewUrl: URL.createObjectURL(file), selectedFile: file}));
              }} />

              {/* SELECTION BACKGROUND COLOR[cite: 23] */}
              <div className="space-y-2 pt-2 border-t border-[#00ffff]/10">
                <label className="text-[10px] text-zinc-500 uppercase tracking-widest flex items-center gap-2">
                  <Palette size={12} className="text-[#00ffff]" /> Background_Preset
                </label>
                <div className="flex flex-wrap items-center gap-3">
                  {colorPresets.map((color) => (
                    <button
                      key={color.name}
                      onClick={() => setRembgData(p => ({...p, bgColor: color.value}))}
                      className={`w-7 h-7 rounded-full border-2 transition-all ${color.class} ${rembgData.bgColor === color.value ? 'scale-110 border-[#00ffff] ring-2 ring-[#00ffff]/30' : 'border-transparent'}`}
                    />
                  ))}
                  {/* CUSTOM COLOR PICKER[cite: 23] */}
                  <div className="flex items-center gap-2 ml-auto border-l border-[#00ffff]/20 pl-3">
                    <span className="text-[9px] text-zinc-500 uppercase">Custom:</span>
                    <input 
                      type="color" 
                      value={rembgData.bgColor === 'transparent' ? '#000000' : rembgData.bgColor} 
                      onChange={(e) => setRembgData(p => ({...p, bgColor: e.target.value}))}
                      className="w-8 h-8 bg-transparent border-none cursor-pointer p-0"
                    />
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <label className="text-[10px] text-zinc-500 uppercase">Engine</label>
                <select value={rembgData.model} onChange={(e) => setRembgData(p => ({...p, model: e.target.value}))} className="w-full bg-black border border-[#00ffff]/20 p-2 text-[#00ffff] text-xs outline-none">
                  <option value="u2net">u2net (Standard)</option>
                  <option value="isnet-general-use">isnet (General)</option>
                </select>
              </div>

              <button onClick={handleRembgSubmit} disabled={rembgData.loading || (rembgData.inputMode === 'live' && !rembgData.isLiveActive)} className="w-full py-4 bg-[#00ffff] text-black font-black uppercase tracking-[0.2em] shadow-[0_0_15px_#00ffff44] flex items-center justify-center gap-2">
                {rembgData.loading ? <Loader2 className="animate-spin" /> : <Cpu size={18} />}
                {rembgData.loading ? 'Decoding...' : 'Execute Decoding'}
              </button>
            </div>

            {/* PANEL HASIL[cite: 23] */}
            <div className="space-y-6">
              <div className="bg-zinc-950 border-2 border-[#00ffff]/20 p-4 rounded-sm aspect-video flex items-center justify-center overflow-hidden relative shadow-2xl">
                <div className="absolute top-2 left-2 flex items-center gap-2 z-10">
                   <div className="text-[10px] text-[#00ffff] font-bold uppercase tracking-widest bg-black/60 px-2 py-1 border border-[#00ffff]/20">Result_Buffer</div>
                   {rembgData.result.image && (
                     <button onClick={() => downloadFlattenedImage(rembgData.result.image, 'face_rembg.png', rembgData.bgColor)} className="bg-[#00ffff] text-black p-1 hover:bg-white transition-colors flex items-center gap-1 text-[9px] font-bold px-2">
                       <Download size={14} /> UNDUH
                     </button>
                   )}
                </div>
                <div style={{ backgroundColor: rembgData.bgColor }} className={`w-full h-full flex items-center justify-center transition-colors duration-500 ${rembgData.bgColor === 'transparent' ? 'bg-[url("https://www.transparenttextures.com/patterns/carbon-fibre.png")]' : ''}`}>
                  {rembgData.result.image ? <img src={rembgData.result.image} className="h-full w-full object-contain drop-shadow-2xl" /> : <span className="text-zinc-800 text-[10px] uppercase animate-pulse">Awaiting Stream...</span>}
                </div>
              </div>
              
              <div className="bg-zinc-950 border-2 border-[#00ffff]/20 p-4 rounded-sm aspect-video flex items-center justify-center overflow-hidden relative shadow-2xl">
                <div className="absolute top-2 left-2 text-[10px] text-[#00ffff] font-bold uppercase tracking-widest bg-black/60 px-2 py-1 border border-[#00ffff]/20 z-10">Alpha_Mask</div>
                {rembgData.result.mask ? <img src={rembgData.result.mask} className="h-full w-full object-contain brightness-125 hue-rotate-180" /> : <span className="text-zinc-800 text-[10px] uppercase tracking-[0.5em]">Empty_Mask_Buffer</span>}
              </div>
            </div>
          </div>
        </div>
      ) : (
        /* --- TAB ASLI: PENDAFTARAN & VERIFIKASI ---[cite: 23] */
        <>
          {activeTab === 'face_enrollment' && (
            <div className="bg-zinc-900/80 p-4 border-2 border-[#00ffff]/30 rounded-sm flex flex-col gap-2 shrink-0 shadow-lg animate-in fade-in slide-in-from-top-4">
              <label className="text-[16px] font-black text-white uppercase tracking-widest flex items-center gap-2">
                <User size={18} /> PILIH TARGET PENDAFTARAN
              </label>
              <select
                value={userData.userId}
                onChange={handleUserSelection}
                disabled={isLoadingUsers || isProcessing}
                className="w-full bg-black border border-[#00ffff]/20 p-2 text-[#00ffff] text-[16px] outline-none focus:border-[#00ffff] transition-colors cursor-pointer"
              >
                <option value="">-- PILIH PERSONEL ({availableUsers.length} TERDAFTAR) --</option>
                {availableUsers.map((user) => (
                  <option key={user.UserID} value={user.UserID}>
                    ID: {user.UserID} | {user.Name}
                  </option>
                ))}
              </select>
              {userData.userId && (
                <div className="text-[12px] text-emerald-400 font-bold tracking-widest uppercase animate-pulse">
                  Sesi Aktif: {userData.name} (UID_{userData.userId})
                </div>
              )}
            </div>
          )}

          <div className="flex-1 flex flex-col lg:flex-row gap-6 overflow-hidden">
            <div className="flex-1 flex flex-col gap-4 overflow-hidden">
              {/* Header Controls */}
              <div className="flex items-center justify-between bg-zinc-900/60 p-3 border border-[#00ffff]/10 rounded-sm shrink-0">
                <div className="flex items-center gap-3">
                  <div className={`w-3 h-3 rounded-full ${isConnected ? 'bg-emerald-500 animate-pulse' : 'bg-red-500'}`} />
                  <span className={`text-[16px] font-black uppercase tracking-widest ${isConnected ? 'text-emerald-400' : 'text-red-400'}`}>
                    {isConnected ? 'KAMERA_AKTIF' : 'KAMERA_OFFLINE'}
                  </span>
                </div>
                
                {/* BARISAN TOMBOL KONTROL YANG DIPERBAIKI */}
                <div className="flex gap-2">
                  <button 
                    onClick={isConnected ? stopCamera : startCamera} 
                    className={`px-4 py-1.5 border-2 text-[16px] font-black uppercase rounded-sm transition-all flex items-center gap-2 ${isConnected ? 'border-red-500 text-red-500 hover:bg-red-500 hover:text-white' : 'border-[#00ffff] text-[#00ffff] hover:bg-[#00ffff] hover:text-black'}`}
                  >
                    <Power size={18} /> {isConnected ? 'Stop Sensor' : 'Start Sensor'}
                  </button>

                  {/* FIX CRITICAL: Menyisipkan Tombol Capture di Tengah Barisan */}
                  <button 
                    onClick={takePhoto}
                    disabled={!isConnected}
                    className="px-4 py-1.5 border-2 border-amber-500 text-amber-400 text-[16px] font-black uppercase rounded-sm hover:bg-amber-500 hover:text-black disabled:opacity-30 disabled:hover:bg-transparent disabled:hover:text-amber-400 transition-all flex items-center gap-2"
                  >
                    <Camera size={18} /> Capture
                  </button>

                  {activeTab === 'face_verification' ? (
                    <button onClick={handleMatchAction} disabled={!isConnected || isProcessing} className="px-4 py-1.5 border-2 border-[#00ffff] text-[#00ffff] text-[16px] font-black uppercase rounded-sm hover:bg-[#00ffff] hover:text-black disabled:opacity-30 transition-all flex items-center gap-2">
                      <CheckCircle size={18} /> Matching
                    </button>
                  ) : (
                    <button onClick={handleEnrollAction} disabled={!isConnected || isProcessing || !userData.userId} className="px-4 py-1.5 border-2 border-emerald-500 text-emerald-400 text-[16px] font-black uppercase rounded-sm hover:bg-emerald-500 hover:text-white disabled:opacity-30 transition-all flex items-center gap-2">
                      <Save size={18} /> Enroll Wajah
                    </button>
                  )}
                </div>
              </div>

              {/* Area Utama: Tabel Data atau Hasil Matching */}
              <div className="flex-1 border-2 border-[#00ffff]/20 bg-zinc-950/60 rounded-sm overflow-hidden flex flex-col relative">
                <div className="bg-[#00ffff]/10 px-4 py-2 border-b border-[#00ffff]/20 flex justify-between items-center shrink-0">
                  <span className="text-[18px] font-black text-[#00ffff] uppercase tracking-widest">
                    {activeTab === 'face_enrollment' ? 'DATA_PERSONEL' : 'VERIFICATION_TERMINAL'}
                  </span>
                </div>

                <div className="flex-1 overflow-auto custom-scrollbar">
                  {activeTab === 'face_enrollment' ? (
                    isProcessing ? (
                      <div className="h-full flex flex-col items-center justify-center gap-3 opacity-50">
                        <Loader2 size={32} className="text-[#00ffff] animate-spin" />
                        <span className="text-[10px] uppercase tracking-widest text-[#00ffff]">Menarik Data...</span>
                      </div>
                    ) : biometricRecords.length > 0 ? (
                      <table className="w-full text-[14px] border-collapse">
                        <thead className="bg-black/60 sticky top-0 text-[#00ffff] uppercase font-bold border-b border-[#00ffff]/10">
                          <tr>
                            <th className="p-3 text-left">UID</th>
                            <th className="p-3 text-left">Nama Personel</th>
                            <th className="p-3 text-left">Citra Biometrik</th>
                            <th className="p-3 text-right">Aksi</th>
                          </tr>
                        </thead>
                        <tbody className="text-zinc-300 text-[16px]">
                          {biometricRecords.map((record, idx) => (
                            <tr key={idx} className="border-b border-[#00ffff]/5 hover:bg-[#00ffff]/5 transition-colors">
                              <td className="p-3 font-mono font-bold text-white">{record.UserID}</td>
                              <td className="p-3 font-bold uppercase text-emerald-400">{userData.name || "Unknown"}</td>
                              <td className="p-3">
                                <div className="w-18 h-18 bg-black border border-white/10 rounded-sm overflow-hidden group">
                                   <img src={`data:image/jpeg;base64,${record.Image}`} className="w-full h-full object-cover grayscale group-hover:grayscale-0 transition-all" alt="face" />
                                </div>
                              </td>
                              <td className="p-3 text-right">
                                <button onClick={() => handleDelete(record.UserID)} className="p-2 text-red-500 hover:bg-red-500 hover:text-white rounded-sm border border-red-500/20 transition-all">
                                   <Trash2 size={12} />
                                </button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    ) : (
                      <div className="h-full flex flex-col items-center justify-center text-zinc-100 italic gap-4 py-20">
                        <Database size={72} strokeWidth={1} className="opacity-20" />
                        <span className="text-[16px] uppercase tracking-[0.4em]">
                          {userData.userId ? `DATA KOSONG UNTUK ${userData.name}` : 'SILAKAN PILIH PERSONEL'}
                        </span>
                      </div>
                    )
                  ) : (
                    <div className="p-6 h-full flex flex-col gap-6">
                       {matchResult ? (
                         <div className="p-6 border-2 border-emerald-500/40 bg-emerald-500/5 rounded-sm animate-in fade-in slide-in-from-left duration-500 flex flex-col gap-6 relative overflow-hidden group">
                            <div className="absolute top-0 right-0 p-4 opacity-10 group-hover:opacity-20 transition-opacity">
                              <UserCheck size={80} className="text-emerald-400" />
                            </div>
                            <div className="grid grid-cols-2 gap-12 relative z-10">
                               <div className="flex flex-col gap-1">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Nama Lengkap</span>
                                  <span className="text-[18px] font-mono font-bold uppercase text-white truncate drop-shadow-[0_0_8px_rgba(255,255,255,0.2)]">{matchResult.name}</span>
                               </div>
                               <div className="flex flex-col gap-1">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Authorization</span>
                                  <div className="flex items-center gap-2 text-emerald-400">
                                    <ShieldCheck size={16} className="animate-pulse" />
                                    <span className="text-xl font-black uppercase tracking-tighter">{matchResult.status}</span>
                                  </div>
                               </div>
                               <div className="flex flex-col gap-1">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">User ID</span>
                                  <span className="text-[18px] font-bold text-[#00ffff] bg-[#00ffff]/10 px-3 py-1 w-fit border border-[#00ffff]/20 rounded-sm font-mono">{matchResult.userId}</span>
                               </div>
                            </div>
                         </div>
                       ) : (
                         <div className="h-full flex flex-col items-center justify-center text-zinc-700 italic opacity-20 gap-4 py-20">
                            <Scan size={64} strokeWidth={1} />
                            <span className="text-[11px] uppercase tracking-[0.5em]">Awaiting_Sensor_Trigger</span>
                         </div>
                       )}

                       {faceAttributes && (
                         <div className="p-5 border-2 border-[#00ffff]/30 bg-black/40 rounded-sm flex flex-col gap-4 animate-in fade-in duration-700">
                            <div className="flex items-center gap-2 text-[#00ffff] border-b border-[#00ffff]/10 pb-2">
                               <Dna size={14} />
                               <span className="text-[18px] font-black uppercase tracking-[0.2em]">Atribut Analisis</span>
                            </div>
                            <div className="grid grid-cols-3 sm:grid-cols-5 gap-4">
                               <div className="flex flex-col p-2 bg-zinc-900/60 border border-white/5 rounded-sm">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Mask</span>
                                  <span className={`text-[18px] font-black uppercase mt-1 ${faceAttributes.Mask === 'No Mask' ? 'text-emerald-400' : 'text-yellow-400'}`}>{faceAttributes.Mask}</span>
                               </div>
                               <div className="flex flex-col p-2 bg-zinc-900/60 border border-white/5 rounded-sm">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Gender</span>
                                  <span className="text-[18px] font-black uppercase text-white mt-1">{faceAttributes.Gender}</span>
                               </div>
                               <div className="flex flex-col p-2 bg-zinc-900/60 border border-white/5 rounded-sm">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Age</span>
                                  <span className="text-[18px] font-black text-[#00ffff] mt-1">{faceAttributes.Age} <span className="text-[18px] font-normal text-zinc-500">Yrs</span></span>
                               </div>
                               <div className="flex flex-col p-2 bg-zinc-900/60 border border-white/5 rounded-sm">
                                  <span className="text-[14px] text-zinc-500 uppercase font-black">Spoof</span>
                                  <span className={`text-[18px] font-black uppercase mt-1 ${faceAttributes.Spoof === 'Real' ? 'text-emerald-400' : 'text-rose-500'}`}>{faceAttributes.Spoof}</span>
                               </div>
                            </div>
                         </div>
                       )}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* SISI KIRI: Live Feed Standar Biometrik */}
{/* =========================================================================
                PANEL KANAN: LIVE TRACKING FEED (RESULTIMAGES WITH BOUNDING BOX POLLING)
            ========================================================================= */}
            <div className="w-full lg:w-[400px] border-2 border-[#00ffff]/40 mt-2 bg-zinc-900/60 p-5 relative rounded-sm shadow-2xl flex flex-col h-full min-h-[400px]">
              <div className="absolute -top-[12px] left-6 bg-white text-black mt px-4 py-0.5 text-[14px] font-black uppercase z-30 shadow-md flex items-center gap-1.5">
                <Activity size={14} className="text-black animate-pulse" /> Live_Tracking_Feed
              </div>

              <div className="flex-1 flex flex-col gap-4 overflow-y-auto custom-scrollbar pt-2">
                
                {/* SUB-PANEL 1: RESULTIMAGES (Menampilkan olahan kotak pelacak dari backend) */}
                <div className="flex flex-col gap-1.5">
                  <span className="text-[11px] text-zinc-400 uppercase font-black tracking-widest block">
                    Result Images
                  </span>
                  <div className="w-full aspect-video bg-black border border-[#00ffff]/20 rounded-sm overflow-hidden flex items-center justify-center relative bg-zinc-950">
                    {isConnected && image ? (
                      <img 
                        src={image} 
                        className="w-full h-full object-contain animate-in fade-in duration-200" 
                        alt="Result Face Tracking Box" 
                      />
                    ) : (
                      <div className="flex flex-col items-center justify-center opacity-40">
                        <Video size={28} className="text-zinc-600 mb-1" />
                        <span className="text-[11px] font-black uppercase tracking-wider text-zinc-500">Awaiting Active Stream</span>
                      </div>
                    )}
                  </div>
                </div>

                {/* SUB-PANEL 2: TRACKING MATRIX CANVAS (Tempat Hasil Foto Terhapus Latar Belakang) */}
                <div className="flex flex-col gap-1.5 flex-1 min-h-[18px]">
                  <span className="text-[11px] text-zinc-400 uppercase font-black tracking-widest block">
                    Tracking Matrix Canvas
                  </span>
                  <div className="w-full flex-1 bg-black border border-[#00ffff]/20 rounded-sm overflow-hidden flex items-center justify-center relative bg-zinc-950 min-h-[180px]">
                    {/* FIX: Setel className block tanpa pengkondisian hidden agar gambar hasil capture mengunci di layar */}
                    <canvas 
                      ref={cameraCanvasRef} 
                      className="w-full h-full object-contain block" 
                    />
                    {!isConnected && (
                      <div className="absolute inset-0 flex flex-col items-center justify-center opacity-30">
                        <Layers size={36} className="text-zinc-600 mb-2" />
                        <span className="text-[12px] font-black uppercase tracking-widest text-zinc-500">SIGNAL_LOST</span>
                      </div>
                    )}
                  </div>
                </div>

              </div>
            </div>
          </div>
        </>
      )}

      <style jsx>{`
        @keyframes pixel-scan { 0% { top: 0; } 100% { top: 100%; } }
        .animate-pixel-scan { position: absolute; height: 2px; width: 100%; animation: pixel-scan 2.5s linear infinite; }
        .custom-scrollbar::-webkit-scrollbar { width: 3px; }
        .custom-scrollbar::-webkit-scrollbar-thumb { background: rgba(0, 255, 255, 0.2); }
      `}</style>
    </div>
  );
};

export default FaceRecognitionModule;