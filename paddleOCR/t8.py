import os
import time
import io
import base64
import uvicorn
import uuid
import shutil
import json
import sys
from fastapi import FastAPI, UploadFile, File, HTTPException
from paddleocr import PaddleOCR
from PIL import Image
import numpy as np
from fastapi.middleware.cors import CORSMiddleware


# ==========================================
# KONFIGURASI APP
# ==========================================
app = FastAPI(title="PaddleOCR Background Service", version="1.3")

origins = [
    "http://localhost.tiangolo.com",
    "https://localhost.tiangolo.com",
    "http://localhost",
    "http://localhost:3000",
    "http://localhost:3001",
    "http://127.0.0.1:3000",
    "http://127.0.0.1:3001",
]

app.add_middleware(
    CORSMiddleware,
    allow_origins=origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

STORAGE_DIR = "ocr_results"
if not os.path.exists(STORAGE_DIR):
    os.makedirs(STORAGE_DIR)

TEMP_BASE_DIR = "temp_processing"
if not os.path.exists(TEMP_BASE_DIR):
    os.makedirs(TEMP_BASE_DIR)


# ==========================================
# INISIALISASI OCR - PERBAIKAN AKHIR
# ==========================================
def create_ocr_engine(use_mkldnn=False):
    """Membuat OCR engine dengan konfigurasi yang benar"""
    try:
        print(f"Mencoba inisialisasi PaddleOCR dengan MKLDNN={use_mkldnn}...")
        
        # ✅ KONFIGURASI STABIL - HANYA PARAMETER TERBARU
        config = {
            'lang': 'ch',
            'enable_mkldnn': use_mkldnn,
            'cpu_threads': 2 if use_mkldnn else 4,
            'ocr_version': 'PP-OCRv4',
            # ✅ PARAMETER TERBARU (TIDAK DEPRECATED)
            'use_textline_orientation': False,
            'text_det_thresh': 0.3,
            'text_det_box_thresh': 0.6,
            # ❌ HAPUS SEMUA PARAMETER DEPRECATED
            'use_doc_orientation_classify': False,
            'use_doc_unwarping': False,
            'text_detection_model_dir': None,
            'text_recognition_model_dir': None,
        }
        
        ocr = PaddleOCR(**config)
        print(f"✅ PaddleOCR berhasil dengan MKLDNN={use_mkldnn}")
        return ocr
        
    except Exception as e:
        error_msg = str(e)
        print(f"⚠️ Error inisialisasi: {error_msg}")
        
        # ✅ Jika error karena mutually exclusive, coba konfigurasi minimal
        if "mutually exclusive" in error_msg.lower():
            print("⚠️ Konflik parameter, mencoba konfigurasi minimal...")
            try:
                # 🔥 KONFIGURASI MINIMAL - HANYA YANG ESSENTIAL
                minimal_config = {
                    'lang': 'ch',
                    'enable_mkldnn': use_mkldnn,
                    'ocr_version': 'PP-OCRv4',
                    'use_textline_orientation': False,
                }
                ocr = PaddleOCR(**minimal_config)
                print("✅ PaddleOCR berhasil dengan konfigurasi minimal")
                return ocr
            except Exception as e2:
                print(f"⚠️ Gagal juga: {e2}")
                raise
        
        # ✅ Coba tanpa MKLDNN jika sebelumnya pakai
        if use_mkldnn:
            print("⚠️ Gagal dengan MKLDNN, mencoba tanpa MKLDNN...")
            return create_ocr_engine(False)
        else:
            raise


# Inisialisasi OCR
print("Sedang menginisialisasi model PaddleOCR...")
try:
    ocr_engine = create_ocr_engine(False)
except Exception as e:
    print(f"FATAL: Tidak bisa inisialisasi PaddleOCR: {e}")
    print("\n🔧 Solusi:")
    print("  1. Hapus cache: rmdir /s /q C:\\Users\\LattePanda\\.paddlex")
    print("  2. Update PaddleOCR: pip install paddleocr --upgrade")
    print("  3. Atau downgrade: pip install paddleocr==2.7.0")
    sys.exit(1)


# ==========================================
# HELPER FUNCTIONS
# ==========================================
def get_text_from_result(res):
    """Ekstraksi teks dari hasil PaddleOCR."""
    texts = []
    try:
        if hasattr(res, 'res'):
            res_data = res.res
            if isinstance(res_data, dict):
                if 'rec_texts' in res_data:
                    texts = list(res_data['rec_texts'])
        elif isinstance(res, dict):
            if 'rec_texts' in res:
                texts = list(res['rec_texts'])
            elif 'page_res' in res:
                texts = [line.get('rec_text', '') for line in res['page_res']]
        else:
            if isinstance(res, (list, tuple)):
                for item in res:
                    if isinstance(item, (list, tuple)) and len(item) >= 2:
                        if isinstance(item[1], (list, tuple)) and len(item[1]) >= 1:
                            texts.append(str(item[1][0]))
                        else:
                            texts.append(str(item[1]))
    except Exception as e:
        print(f"⚠️ Error extracting text: {e}")
    
    return [str(t) for t in texts if t]


def convert_to_markdown(all_extracted_texts):
    if not all_extracted_texts:
        return ""
    return "\n\n".join(all_extracted_texts)


# ==========================================
# ENDPOINTS API
# ==========================================
@app.post("/parse-document")
async def parse_document(file: UploadFile = File(...)):
    if not file.content_type.startswith("image/"):
        raise HTTPException(status_code=400, detail="File harus berupa gambar.")

    request_id = str(uuid.uuid4())
    request_storage_path = os.path.join(STORAGE_DIR, request_id)
    request_temp_dir = os.path.join(TEMP_BASE_DIR, request_id)
    
    os.makedirs(request_storage_path)
    os.makedirs(request_temp_dir)
    
    try:
        contents = await file.read()
        
        if len(contents) < 100:
            raise HTTPException(status_code=400, detail="File gambar terlalu kecil atau kosong.")
        
        image_pil = Image.open(io.BytesIO(contents)).convert('RGB')
        image_np = np.array(image_pil)

        if image_np.size == 0:
            raise HTTPException(status_code=400, detail="Gambar tidak valid.")
        
        print(f"📷 Memproses gambar: {image_np.shape}")

        start_time = time.time()
        
        # ✅ PREDIKSI
        try:
            results = ocr_engine.predict(input=image_np)
        except Exception as e:
            print(f"⚠️ Error predict: {e}")
            results = ocr_engine.predict(
                input=image_np,
                text_det_thresh=0.3,
                text_det_box_thresh=0.6
            )
        
        process_time = time.time() - start_time

        all_text = []
        base64_visual = ""

        if results:
            if not isinstance(results, list):
                results = [results]

            for res in results:
                page_texts = get_text_from_result(res)
                all_text.extend(page_texts)

                try:
                    if hasattr(res, 'save_to_img'):
                        res.save_to_img(save_path=request_temp_dir)
                        
                        output_files = [f for f in os.listdir(request_temp_dir) if f.lower().endswith(('.jpg', '.png', '.jpeg'))]
                        if output_files:
                            source_file = os.path.join(request_temp_dir, output_files[0])
                            target_visual_path = os.path.join(request_storage_path, "visualization.jpg")
                            shutil.copy(source_file, target_visual_path)
                            
                            with open(target_visual_path, "rb") as img_file:
                                base64_visual = base64.b64encode(img_file.read()).decode('utf-8')
                except Exception as e:
                    print(f"⚠️ Error saving visualization: {e}")

        markdown_content = convert_to_markdown(all_text)

        response_data = {
            "status": "success",
            "request_id": request_id,
            "process_time_seconds": round(process_time, 2),
            "timestamp": time.strftime("%Y-%m-%d %H:%M:%S"),
            "data": {
                "text": all_text,
                "markdown_source": markdown_content,
                "visualization_base64": f"data:image/jpeg;base64,{base64_visual}" if base64_visual else None
            }
        }

        json_save_path = os.path.join(request_storage_path, "result.json")
        with open(json_save_path, "w", encoding="utf-8") as f:
            json.dump(response_data, f, ensure_ascii=False, indent=4)

        print(f"✅ OCR berhasil dalam {round(process_time, 2)} detik, {len(all_text)} teks ditemukan")
        return response_data

    except HTTPException:
        raise
    except Exception as e:
        import traceback
        error_detail = traceback.format_exc()
        print(f"❌ Error detail: {error_detail}")
        
        error_msg = str(e)
        if "ConvertPirAttribute2RuntimeAttribute" in error_msg:
            error_msg = "OneDNN compatibility issue. Server running without MKLDNN."
        elif "mutually exclusive" in error_msg.lower():
            error_msg = "Parameter conflict in PaddleOCR. Using minimal configuration."
        
        raise HTTPException(status_code=500, detail=f"Terjadi kesalahan: {error_msg}")
    
    finally:
        if os.path.exists(request_temp_dir):
            try:
                shutil.rmtree(request_temp_dir)
            except Exception as e:
                print(f"⚠️ Error cleaning temp dir: {e}")


@app.get("/get-result/{request_id}")
async def get_result(request_id: str):
    json_path = os.path.join(STORAGE_DIR, request_id, "result.json")
    
    if not os.path.exists(json_path):
        raise HTTPException(status_code=404, detail="Hasil tidak ditemukan.")
    
    with open(json_path, "r", encoding="utf-8") as f:
        data = json.load(f)
    
    return data


@app.get("/health")
async def health_check():
    return {
        "status": "ready",
        "model": "PP-OCRv4 Mobile",
        "storage_path": os.path.abspath(STORAGE_DIR),
        "mkldnn_enabled": False,
        "use_textline_orientation": False
    }


if __name__ == "__main__":
    uvicorn.run(app, host="0.0.0.0", port=8001)