from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from datetime import datetime
from typing import Optional
from sqlalchemy.orm import Session

from app.core.db import get_db
from app.models.field import Field

router = APIRouter(prefix="/api/fields", tags=["fields"])


class FieldIn(BaseModel):
    id: str
    name: str
    area_hectares: float = 0.0
    soil_type: str = "Loamy"
    crop_type: str = "Wheat"
    nitrogen: float = 40.0
    phosphorus: float = 40.0
    potassium: float = 40.0
    humidity: float = 60.0
    rainfall: float = 100.0
    latitude: Optional[float] = None
    longitude: Optional[float] = None


class FieldOut(BaseModel):
    id: str
    name: str
    area_hectares: float
    soil_type: str
    crop_type: str
    nitrogen: float
    phosphorus: float
    potassium: float
    humidity: float
    rainfall: float
    latitude: Optional[float] = None
    longitude: Optional[float] = None

    model_config = {"from_attributes": True}


class FieldUpdate(BaseModel):
    name: Optional[str] = None
    soil_type: Optional[str] = None
    crop_type: Optional[str] = None
    nitrogen: Optional[float] = None
    phosphorus: Optional[float] = None
    potassium: Optional[float] = None
    humidity: Optional[float] = None
    rainfall: Optional[float] = None
    latitude: Optional[float] = None
    longitude: Optional[float] = None


@router.get("", response_model=list[FieldOut])
def list_fields(db: Session = Depends(get_db)):
    return db.query(Field).all()


@router.post("", response_model=FieldOut)
def create_field(payload: FieldIn, db: Session = Depends(get_db)):
    existing = db.query(Field).filter(Field.id == payload.id).first()
    if existing:
        raise HTTPException(status_code=409, detail="Field already exists")
    field = Field(**payload.model_dump())
    db.add(field)
    db.commit()
    db.refresh(field)
    return field


@router.patch("/{field_id}", response_model=FieldOut)
def update_field(field_id: str, payload: FieldUpdate, db: Session = Depends(get_db)):
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    for key, val in payload.model_dump(exclude_unset=True).items():
        setattr(field, key, val)
    db.commit()
    db.refresh(field)
    return field


@router.get("/{field_id}", response_model=FieldOut)
def get_field(field_id: str, db: Session = Depends(get_db)):
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    return field


@router.get("/{field_id}/soilgrids")
def get_field_soilgrids(
    field_id: str, 
    depth: str = "0-5cm", 
    db: Session = Depends(get_db)
):
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        field = db.query(Field).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    
    from app.services.soilgrid_service import get_soilgrid_properties
    return get_soilgrid_properties(field.latitude, field.longitude, field.soil_type, depth)


@router.get("/{field_id}/scanner")
def get_field_scanner(
    field_id: str, 
    db: Session = Depends(get_db)
):
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        field = db.query(Field).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    
    from app.services.soilgrid_service import get_soilgrid_all_depths
    return get_soilgrid_all_depths(field.latitude, field.longitude, field.soil_type)

@router.get("/{field_id}/satellite")
def get_field_satellite(field_id: str, days: int = 60, db: Session = Depends(get_db)):
    """Спутник (NASA SMAP L4, MODIS NDVI) по полю и сверка с его датчиками."""
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    from app.services.satellite_service import field_report
    return field_report(db, field, days=max(14, min(days, 180)))


@router.get("/{field_id}/work-check")
def get_work_check(field_id: str, kind: str, at: datetime, db: Session = Depends(get_db)):
    """Подтвердили ли датчик и спутник работу (water | fertilizer | protection) около времени at."""
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    from app.services.work_check import check
    return check(db, field, kind, at)


@router.get("/{field_id}/analysis")
def get_field_analysis(
    field_id: str, 
    depth: str = "0-5cm", 
    db: Session = Depends(get_db)
):
    """
    Returns an agronomic analysis based on SoilGrids properties for the given field.
    """
    field = db.query(Field).filter(Field.id == field_id).first()
    if not field:
        field = db.query(Field).first()
    if not field:
        raise HTTPException(status_code=404, detail="Field not found")
    
    from app.services.soilgrid_service import get_soilgrid_properties
    from app.services.soil_analysis_service import analyze_soil
    
    soil_data = get_soilgrid_properties(field.latitude, field.longitude, field.soil_type, depth)
    return analyze_soil(soil_data)

