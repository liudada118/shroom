import React, { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { NUMBER_TEXT_COLOR_ALPHA, beginDynamicColorFrame, jetWhite3NoWhite, setDynamicGammaColorEnabled } from '../../assets/util/line'
import { useEquipStore } from '../../store/equipStore'
import { formatPressureCell } from '../../util/pressureDigitAtlas'
import { VISUAL_COLOR_SETTING_DEFAULT } from '../../util/visualSettingStorage'

let contrastColorScopeId = 0

// Calibrated pressure (N/cm²) uses the same three decimals as the 2D view.
function normalizeDisplayValue(value) {
    const numeric = Number(value)
    return formatPressureCell(Number.isFinite(numeric) ? Math.max(0, numeric) : 0)
}

function getTextureColorMax(colorMax) {
    const numeric = Number(colorMax)
    return Number.isFinite(numeric) && numeric > 0 ? numeric : VISUAL_COLOR_SETTING_DEFAULT
}

function diffColor(value, maxAbs) {
    if (!value || maxAbs <= 0) return [225, 228, 232]
    const ratio = Math.min(1, Math.abs(value) / maxAbs)
    if (value > 0) {
        return [255, Math.round(235 - 150 * ratio), Math.round(235 - 180 * ratio)]
    }
    return [Math.round(235 - 180 * ratio), Math.round(235 - 120 * ratio), 255]
}

// visibleMask is the backrest outline used by the 2D view; cells outside it are not drawn.
function shouldHideCell(visibleMask, row, col, width) {
    return Array.isArray(visibleMask) && !visibleMask[row * width + col]
}

function getCellDisplay(rawValue, mode, maxAbs, colorMax) {
    if (rawValue == null || !Number.isFinite(Number(rawValue))) {
        return { displayValue: '—', background: 'rgba(3, 5, 7, 0.3)' }
    }
    const colorValue = Number(rawValue) || 0
    const displayValue = mode === 'diff'
        ? formatPressureCell(colorValue)
        : normalizeDisplayValue(rawValue)
    const color = mode === 'diff'
        ? diffColor(colorValue, maxAbs)
        : jetWhite3NoWhite(0, getTextureColorMax(colorMax), colorValue)
    const background = mode === 'diff'
        ? `rgb(${color[0]}, ${color[1]}, ${color[2]})`
        : `rgba(${color[0]}, ${color[1]}, ${color[2]}, ${NUMBER_TEXT_COLOR_ALPHA})`
    return { displayValue, background }
}

function drawValue(ctx, value, x, y, cellSize) {
    if (cellSize < 6) return
    const text = String(value)
    // Fit decimal pressure text inside its cell; monospace glyphs are about 0.6em wide.
    const fontSize = Math.min(cellSize * 0.58, (cellSize * 0.92) / (Math.max(1, text.length) * 0.6))
    if (fontSize < 4) return
    ctx.globalAlpha = 1
    ctx.fillStyle = '#fff'
    ctx.font = `700 ${fontSize}px monospace`
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    ctx.fillText(text, x + cellSize / 2, y + cellSize / 2)
}

export default function ContrastHeatmap(props) {
    const { title, subtitle, arr = [], width = 32, height = 32, mode = 'normal', className = '', matrixKey = '', colorMax = 1, disableExpand = false, visibleMask = null } = props
    const { i18n } = useTranslation()
    const isEnglish = String(i18n.language || localStorage.getItem('language') || '').toLowerCase().startsWith('en')
    const copy = isEnglish ? {
        diffTitle: 'B-A Difference',
        bGreater: 'B > A',
        nearlyNoChange: 'Nearly no change',
        bLess: 'B < A',
        expand: 'Expand heatmap',
    } : {
        diffTitle: 'B-A 差值',
        bGreater: 'B 大于 A',
        nearlyNoChange: '接近无变化',
        bLess: 'B 小于 A',
        expand: '放大热力图',
    }
    const canvasRef = useRef(null)
    const wrapRef = useRef(null)
    const gridRef = useRef({ offsetX: 0, offsetY: 0, cell: 1, width: 1, height: 1 })
    const colorScopeRef = useRef(null)
    if (!colorScopeRef.current) {
        contrastColorScopeId += 1
        colorScopeRef.current = `contrast-${contrastColorScopeId}`
    }
    const [magnifier, setMagnifier] = useState({ visible: false, col: 0, row: 0, left: 0, top: 0 })
    const [expanded, setExpanded] = useState(false)
    const maxAbs = Math.max(0.001, ...arr.map((value) => Math.abs(Number(value) || 0)))

    useEffect(() => {
        let cleanup = () => {}
        const canvas = canvasRef.current
        const wrap = wrapRef.current
        if (!canvas || !wrap) return cleanup
        const ctx = canvas.getContext('2d')
        const draw = () => {
            const autoColor = Boolean(useEquipStore.getState().settingValue?.autoColor)
            const colorScope = `${colorScopeRef.current}-${matrixKey}-pressure`
            setDynamicGammaColorEnabled(autoColor, colorScope)
            if (mode !== 'diff') {
                beginDynamicColorFrame(arr, colorMax, colorScope)
            }
            const drawWidth = Math.max(1, Number(width) || 1)
            const drawHeight = Math.max(1, Number(height) || 1)
            const rect = wrap.getBoundingClientRect()
            const dpr = window.devicePixelRatio || 1
            const cssWidth = Math.max(1, rect.width)
            const cssHeight = Math.max(1, rect.height)
            canvas.width = Math.floor(cssWidth * dpr)
            canvas.height = Math.floor(cssHeight * dpr)
            canvas.style.width = `${cssWidth}px`
            canvas.style.height = `${cssHeight}px`

            ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
            ctx.clearRect(0, 0, cssWidth, cssHeight)

            const cell = Math.max(1, Math.min(cssWidth / drawWidth, cssHeight / drawHeight))
            const gridWidth = drawWidth * cell
            const gridHeight = drawHeight * cell
            const offsetX = (cssWidth - gridWidth) / 2
            const offsetY = (cssHeight - gridHeight) / 2
            const safeColorMax = getTextureColorMax(colorMax)
            gridRef.current = { offsetX, offsetY, cell, width: drawWidth, height: drawHeight }

            for (let row = 0; row < drawHeight; row++) {
                for (let col = 0; col < drawWidth; col++) {
                    if (shouldHideCell(visibleMask, row, col, drawWidth)) {
                        continue
                    }
                    const rawValue = arr[row * drawWidth + col]
                    const { displayValue, background } = getCellDisplay(rawValue, mode, maxAbs, safeColorMax)
                    const x = offsetX + col * cell
                    const y = offsetY + row * cell
                    ctx.globalAlpha = 1
                    ctx.fillStyle = background
                    ctx.fillRect(x, y, cell, cell)
                    ctx.strokeStyle = 'rgba(0, 0, 0, 0.45)'
                    ctx.lineWidth = Math.max(0.35, Math.min(1, cell * 0.08))
                    ctx.strokeRect(x, y, cell, cell)
                    drawValue(ctx, displayValue, x, y, cell)
                }
            }
        }

        draw()
        if (typeof ResizeObserver !== 'undefined') {
            const observer = new ResizeObserver(draw)
            observer.observe(wrap)
            cleanup = () => observer.disconnect()
        } else {
            window.addEventListener('resize', draw)
            cleanup = () => window.removeEventListener('resize', draw)
        }
        return cleanup
    }, [arr, width, height, mode, maxAbs, matrixKey, colorMax, visibleMask])

    const handleMouseMove = (event) => {
        const wrap = wrapRef.current
        if (!wrap) return
        const rect = wrap.getBoundingClientRect()
        const { offsetX, offsetY, cell, width: drawWidth, height: drawHeight } = gridRef.current
        const x = event.clientX - rect.left
        const y = event.clientY - rect.top
        const col = Math.floor((x - offsetX) / cell)
        const row = Math.floor((y - offsetY) / cell)
        if (col < 0 || row < 0 || col >= drawWidth || row >= drawHeight || shouldHideCell(visibleMask, row, col, drawWidth)) {
            setMagnifier((current) => current.visible ? { ...current, visible: false } : current)
            return
        }
        const size = 172
        const maxLeft = Math.max(8, rect.width - size - 8)
        const maxTop = Math.max(8, rect.height - size - 8)
        const left = Math.min(maxLeft, Math.max(8, x + 14))
        const top = Math.min(maxTop, Math.max(8, y + 14))
        setMagnifier({ visible: true, col, row, left, top })
    }

    const renderMagnifierCells = () => {
        const drawWidth = Math.max(1, Number(width) || 1)
        const drawHeight = Math.max(1, Number(height) || 1)
        const cells = []
        for (let y = 0; y < 5; y++) {
            for (let x = 0; x < 5; x++) {
                const col = magnifier.col + x - 2
                const row = magnifier.row + y - 2
                const inRange = col >= 0 && row >= 0 && col < drawWidth && row < drawHeight
                const hidden = inRange && shouldHideCell(visibleMask, row, col, drawWidth)
                const rawValue = inRange && !hidden ? arr[row * drawWidth + col] : null
                const { displayValue, background } = getCellDisplay(rawValue, mode, maxAbs, colorMax)
                cells.push(
                    <div
                        key={`${x}-${y}`}
                        className={`contrastMagnifierCell ${x === 2 && y === 2 ? 'active' : ''} ${!inRange || hidden ? 'empty' : ''}`}
                        style={{ background: inRange && !hidden ? background : 'rgba(3, 5, 7, 0.92)' }}
                    >
                        {inRange && !hidden ? displayValue : ''}
                    </div>
                )
            }
        }
        return cells
    }

    return (
        <>
        <div className="contrastPanel">
            <div className="contrastPanelHeader">
                <div className="contrastPanelTitle">{title}</div>
                <div className="contrastPanelTools">
                    <span className="contrastPanelSubtitle">{subtitle}</span>
                    {disableExpand ? null : (
                        <button className="panelExpandIcon" type="button" onClick={() => setExpanded(true)} aria-label={copy.expand}>⛶</button>
                    )}
                </div>
            </div>
            <div
                className="contrastCanvasWrap"
                ref={wrapRef}
                onMouseMove={handleMouseMove}
                onMouseLeave={() => setMagnifier((current) => ({ ...current, visible: false }))}
            >
                <canvas ref={canvasRef} className={`canvasThree contrastCanvas ${className}`} />
                {magnifier.visible ? (
                    <div className="contrastMagnifier" style={{ left: magnifier.left, top: magnifier.top }}>
                        {renderMagnifierCells()}
                    </div>
                ) : null}
                {mode === 'diff' ? (
                    <div className="diffLegendOverlay">
                        <div className="diffLegendTitle">{copy.diffTitle}</div>
                        <div><span className="legendRed" />{copy.bGreater}</div>
                        <div><span className="legendWhite" />{copy.nearlyNoChange}</div>
                        <div><span className="legendBlue" />{copy.bLess}</div>
                    </div>
                ) : null}
            </div>
        </div>
        {expanded ? (
            <div className="contrastExpandOverlay" onClick={() => setExpanded(false)}>
                <div className="contrastExpandDialog" onClick={(event) => event.stopPropagation()}>
                    <div className="contrastExpandHeader">
                        <div>
                            <div className="contrastPanelTitle">{title}</div>
                            <div className="contrastPanelSubtitle">{subtitle}</div>
                        </div>
                        <button type="button" onClick={() => setExpanded(false)}>×</button>
                    </div>
                    <ContrastHeatmap
                        title={title}
                        subtitle={subtitle}
                        arr={arr}
                        width={width}
                        height={height}
                        mode={mode}
                        matrixKey={matrixKey}
                        colorMax={colorMax}
                        visibleMask={visibleMask}
                        className={className}
                        disableExpand
                    />
                </div>
            </div>
        ) : null}
        </>
    )
}

