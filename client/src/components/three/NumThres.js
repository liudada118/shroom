import React from 'react'
import { isMoreMatrix } from '../../assets/util/util'
import SquareGrid from './NumThreeColorV3'
import RectangularGrid from './NumThreeColorV4'
import { useEquipStore } from '../../store/equipStore'
import { systemPointConfig } from '../../util/constant'

export default function NumThres({ metricData }) {
    const system = useEquipStore(state => state.systemType)
    const displayType = useEquipStore(state => state.displayType)
    const zoom = useEquipStore(state => state.num2DZoom)
    const dimensions = useEquipStore(state => state.metricDimensions)
    const multiSurface = isMoreMatrix(system)
    const surface = multiSurface ? (displayType.includes('back') ? 'back' : 'sit') : system
    const key = multiSurface ? `${system}-${surface}` : system
    const { width, height } = dimensions?.[surface] || systemPointConfig[key] || { width: 32, height: 32 }
    const Grid = width === height ? SquareGrid : RectangularGrid

    return <Grid key={`${key}-${width}-${height}`} width={width} height={height}
        surface={surface} metricData={metricData} zoom={zoom} />
}
